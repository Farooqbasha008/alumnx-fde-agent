'use strict';

// Context for the Alumnx AI Labs knowledge base.
//
// There are two ways to get the document in front of the answer model, and this
// module owns the choice between them:
//
//   full  - send the whole document, every section, on every question.
//   bm25  - rank 37 section-aware chunks (scripts/build-kb.js), take the best
//           six and the chunk after each, and send only those.
//
// The document is one 29 KB overview, about 7.4k tokens. On 31 Dec 2026 we
// measured both ways on a fixed 14-question set (scripts/eval-retrieval.js and
// scripts/eval-live.js). The whole document never misses a section, and the
// lexical retriever missed five of the twelve answerable questions because the
// customer's words and the document's words did not overlap. At this size the
// extra input tokens cost a fraction of a cent, so `full` is the default and
// `bm25` is what runs once the knowledge base grows past KB_MAX_STUFF_TOKENS.
// The crossover is a token budget, not a chunk count: see ARCHITECTURE.md.

const chunks = require('../kb/chunks.json');
const embed = require('./embed');

const STOP = new Set(
  ('a an the and or of to in for on at by is are was were be been being do does did i we you your my our ' +
    'it its this that these those with as from about what which who how when where why can could should would ' +
    'will shall may might have has had not no yes if then than so such into over under more most other any all ' +
    'me please tell give know want need there here they he she them his her')
    .split(/\s+/)
);

// A small, explicit synonym map. The knowledge base says "Fee", a customer says
// "cost"; without this the price table never surfaces for the most common
// question on the site. Kept short and readable on purpose.
const SYNONYMS = {
  cost: ['fee', 'fees', 'price', 'pricing', 'gst'],
  price: ['fee', 'fees', 'cost'],
  fees: ['fee', 'cost', 'price'],
  duration: ['weeks', 'week', 'months', 'length', 'long'],
  long: ['weeks', 'week', 'duration'],
  start: ['cohort', 'batch', 'dates', 'january', 'february', 'schedule'],
  starting: ['cohort', 'batch', 'dates', 'schedule'],
  cohort: ['batch', 'start', 'dates', 'schedule'],
  batch: ['cohort', 'start', 'dates'],
  schedule: ['cohort', 'batch', 'dates', 'timing'],
  timing: ['schedule', 'dates', 'cohort'],
  placement: ['job', 'jobs', 'career', 'support', 'referral'],
  placements: ['placement', 'job', 'jobs', 'career', 'support'],
  job: ['placement', 'placements', 'career', 'referral'],
  jobs: ['job', 'placement', 'placements', 'career'],
  prize: ['internship', 'referral', 'certificate', 'winner'],
  winners: ['prize', 'internship', 'referral'],
  founder: ['vijender', 'about', 'background'],
  mentorship: ['personalised', 'senior', 'mentor'],
  curriculum: ['week', 'syllabus', 'projects', 'program'],
  refund: ['policy', 'terms'],
  contact: ['support', 'email', 'phone', 'whatsapp']
};

function expand(terms) {
  const out = new Set(terms);
  for (const term of terms) {
    const extra = SYNONYMS[term];
    if (extra) extra.forEach((e) => out.add(e));
  }
  return [...out];
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

const docs = chunks.map((c) => {
  const tokens = tokenize(`${c.section} ${c.section} ${c.text}`);
  const tf = new Map();
  for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
  return { ...c, tokens, tf, length: tokens.length };
});

const N = docs.length;
const avgdl = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, N);
const df = new Map();
for (const doc of docs) {
  for (const term of new Set(doc.tokens)) df.set(term, (df.get(term) || 0) + 1);
}

const K1 = 1.4;
const B = 0.72;

function idf(term) {
  const n = df.get(term) || 0;
  return Math.log(1 + (N - n + 0.5) / (n + 0.5));
}

function search(query, k = 5) {
  const terms = expand(tokenize(query));
  if (!terms.length) return [];
  const scored = docs.map((doc) => {
    let score = 0;
    for (const term of terms) {
      const f = doc.tf.get(term);
      if (!f) continue;
      score += idf(term) * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (doc.length / avgdl))));
    }
    return { doc, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ doc, score }) => ({ id: doc.id, section: doc.section, text: doc.text, score: Number(score.toFixed(3)) }));
}

// Neighbouring chunks often hold the rest of an answer (a heading, a table, the
// next paragraph). Pull the chunk after each hit so the model sees the section
// in order instead of a fragment.
function searchWithNeighbours(query, k = 6) {
  const hits = search(query, k);
  const wanted = new Map();
  for (const hit of hits) {
    const index = docs.findIndex((d) => d.id === hit.id);
    for (const offset of [0, 1]) {
      const doc = docs[index + offset];
      if (!doc) continue;
      if (!wanted.has(doc.id)) wanted.set(doc.id, { id: doc.id, section: doc.section, text: doc.text });
    }
  }
  return { hits, context: [...wanted.values()] };
}


// --- hybrid retrieval -------------------------------------------------------
//
// Keyword search misses when the customer's words and the document's words do
// not overlap ("evenings" against "hours per weekday"); embeddings miss when
// the question needs an exact number or name. Running both and fusing the two
// rankings covers each one's blind spot, and the fused hits are then expanded
// back to the whole section, because a chunk boundary can cut a fee table or a
// date range in half.

async function ensureIndex() {
  return embed.indexCorpus(docs.map((d) => ({ id: d.id, section: d.section, text: d.text })));
}

function denseSearch(queryVector, k = 8) {
  if (!queryVector) return [];
  return docs
    .map((d) => ({
      id: d.id,
      section: d.section,
      text: d.text,
      score: Number(embed.cosine(queryVector, embed.vectorFor(d.id)).toFixed(4))
    }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// Reciprocal rank fusion: each list contributes 1/(60 + rank), so a chunk that
// both retrievers like outranks one that only one of them is sure about.
function fuse(bm25Hits, denseHits, k = 6) {
  const merged = new Map();
  const add = (hit, rank, source) => {
    const entry = merged.get(hit.id) || { id: hit.id, section: hit.section, text: hit.text, bm25: 0, dense: 0, rrf: 0 };
    entry.rrf += 1 / (60 + rank);
    entry[source] = hit.score;
    merged.set(hit.id, entry);
  };
  bm25Hits.forEach((hit, rank) => add(hit, rank, 'bm25'));
  denseHits.forEach((hit, rank) => add(hit, rank, 'dense'));
  return [...merged.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, k)
    .map((h) => ({ ...h, rrf: Number(h.rrf.toFixed(5)) }));
}

function sectionOf(chunkId) {
  const doc = docs.find((d) => d.id === chunkId);
  return doc ? doc.section : null;
}

function sectionText(section) {
  return docs.filter((d) => d.section === section).map((d) => d.text).join('\n\n');
}

// Sections in fused order, each expanded to its full text, under a character
// budget so one long section cannot crowd the others out.
function hybridContext(question, queryVector, opts = {}) {
  const maxSections = opts.maxSections || 4;
  const charBudget = opts.charBudget || 10000;
  const perSectionChars = opts.perSectionChars || 4000;
  const bm25Hits = search(question, 6);
  const denseHits = denseSearch(queryVector, 8);
  const fused = fuse(bm25Hits, denseHits, 8);
  const order = [];
  for (const hit of fused) {
    if (!order.includes(hit.section)) order.push(hit.section);
    if (order.length >= maxSections) break;
  }
  let used = 0;
  const picked = [];
  for (const section of order) {
    let text = sectionText(section);
    if (text.length > perSectionChars) text = `${text.slice(0, perSectionChars)}\n[section continues]`;
    // Truncate to what is left rather than dropping the section: a dropped
    // section is a fact the model never sees, a truncated one still carries its
    // first paragraph, and the first section always gets room.
    const room = charBudget - used;
    if (room < 400) break;
    if (text.length > room) text = `${text.slice(0, room)}\n[section continues]`;
    picked.push({ section, text, chars: text.length });
    used += text.length;
  }
  return {
    hits: fused,
    bm25Hits,
    denseHits,
    sections: picked.map((p) => p.section),
    contextText: picked.map((p) => `[${p.section}]\n${p.text}`).join('\n\n---\n\n'),
    chars: used
  };
}

function sections() {
  return [...new Set(docs.map((d) => d.section))];
}

// The whole document, in document order, each chunk keeping its heading. This
// is the context that gets sent when the corpus is small enough to read whole.
const FULL_TEXT = docs.map((d) => `[${d.section}]\n${d.text}`).join('\n\n---\n\n');
const FULL_CHARS = FULL_TEXT.length;

// Gemini reports the exact prompt token count on every call, and the ledger
// records it. This estimate is only used to decide which strategy to use, so it
// errs high: four characters per token is the usual rule of thumb for English
// and it over-counts this document rather than under-counting it.
function estimateTokens(chars) {
  return Math.ceil(chars / 4);
}

const MAX_STUFF_TOKENS = Number(process.env.KB_MAX_STUFF_TOKENS || 50000);

// KB_STRATEGY forces a mode ('hybrid', 'full', 'bm25'); with no override the
// corpus size decides, and hybrid is the default below the threshold.
function strategy() {
  const forced = String(process.env.KB_STRATEGY || '').toLowerCase();
  if (['hybrid', 'full', 'bm25'].includes(forced)) return forced;
  // Default is the whole document while it fits. Hybrid retrieval is built and
  // measured (see ARCHITECTURE.md): it fixes the vocabulary misses and costs
  // about a third per query, but on the 14-question set it answered fewer
  // questions correctly than reading the whole document, and a wrong date is
  // the failure this product cannot afford. KB_STRATEGY=hybrid switches it on.
  return estimateTokens(FULL_CHARS) <= MAX_STUFF_TOKENS ? 'full' : 'bm25';
}

function fullContext() {
  return {
    text: FULL_TEXT,
    sections: sections(),
    chars: FULL_CHARS,
    estimatedTokens: estimateTokens(FULL_CHARS),
    strategy: 'full'
  };
}

function stats() {
  return {
    chunks: docs.length,
    sections: sections().length,
    chars: FULL_CHARS,
    estimatedTokens: estimateTokens(FULL_CHARS),
    maxStuffTokens: MAX_STUFF_TOKENS,
    strategy: strategy()
  };
}

module.exports = {
  search,
  ensureIndex,
  denseSearch,
  fuse,
  sectionText,
  sectionOf,
  hybridContext,
  searchWithNeighbours,
  fullContext,
  strategy,
  stats,
  sections,
  estimateTokens,
  chunkCount: docs.length
};
