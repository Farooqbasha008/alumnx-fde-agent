'use strict';

// Context for the Alumnx AI Labs knowledge base.
//
// The default is a hybrid retriever: BM25 on the words in the question plus
// cosine similarity on Gemini embeddings, fused by reciprocal rank. Keyword
// search alone drops questions where the customer's words and the document's
// words do not overlap ("what does my evening look like" against "hours per
// weekday"); the embedding half catches those. Fusion is by rank, not by score,
// because BM25 scores and cosine similarities are not on the same scale and a
// tuned weight is one more number nobody can defend later.
//
// A hit is expanded to its parent section before it reaches the model: sections
// of this document run to seven chunks, and a retrieved chunk without its
// heading or its table rows is the failure mode the first version had. Expansion
// stops at KB_CONTEXT_TOKENS so one broad question cannot pull the whole
// document back in.
//
// Three modes, chosen by KB_STRATEGY (default hybrid):
//   hybrid - BM25 + embeddings, fused, parent-section expansion. The default.
//   bm25   - keyword search only. Kept for the measurement in ARCHITECTURE.md.
//   full   - the whole document every time. Kept for the same measurement.
//
// scripts/eval-retrieval.js measures the retrieval half on its own;
// scripts/eval-live.js measures the answers a deployment gives.

const chunks = require('../kb/chunks.json');
const embeddings = require('../kb/embeddings.json');

const STOP = new Set(
  ('a an the and or of to in for on at by is are was were be been being do does did i we you your my our ' +
    'it its this that these those with as from about what which who how when where why can could should would ' +
    'will shall may might have has had not no yes if then than so such into over under more most other any all ' +
    'me please tell give know want need there here they he she them his her')
    .split(/\s+/)
);

// A small, explicit synonym map. The knowledge base says "Fee", a customer says
// "cost"; without this the price table never surfaces for the most common
// question on the site. Kept short and readable on purpose. It only helps the
// keyword half; the embedding half needs no dictionary.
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
  contact: ['support', 'email', 'phone', 'whatsapp'],
  evening: ['hours', 'weekday', 'daily', 'time'],
  evenings: ['hours', 'weekday', 'daily', 'time']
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
// in order instead of a fragment. This is what bm25 mode and the retrieval
// measurement use; hybrid mode expands to the whole parent section instead.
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

// ---- embeddings -----------------------------------------------------------
// kb/embeddings.json is built once by scripts/build-embeddings.js and committed,
// so the document side costs nothing per question. Only the question itself is
// embedded at request time: about 20 tokens, roughly $0.000003 at Embedding
// prices, which is noise next to the answer call.

// Vectors are stored quantised to int8 (see scripts/build-embeddings.js). Scale
// them back to floats once, here, so the comparison itself stays ordinary.
const SCALE = embeddings.quantized === 'int8' ? 1 / 127 : 1;
const VECTORS = new Map(
  Object.entries(embeddings.vectors || {}).map(([id, values]) => [id, values.map((v) => v * SCALE)])
);

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function embeddingSearch(queryVector, k = 12) {
  if (!queryVector) return [];
  return docs
    .map((doc) => ({ id: doc.id, section: doc.section, text: doc.text, score: cosine(queryVector, VECTORS.get(doc.id)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((r) => ({ ...r, score: Number(r.score.toFixed(4)) }));
}

// Reciprocal rank fusion. A chunk that both halves like outranks one that only
// one half likes, and the constant keeps a single confident first place from
// swamping everything else. No tuned weights.
const RRF_K = 60;

function fuse(lists) {
  const fused = new Map();
  for (const list of lists) {
    list.forEach((hit, index) => {
      const entry = fused.get(hit.id) || { id: hit.id, section: hit.section, text: hit.text, rrf: 0, ranks: {} };
      entry.rrf += 1 / (RRF_K + index + 1);
      entry.ranks[list === lists[0] ? 'bm25' : 'embedding'] = index + 1;
      fused.set(hit.id, entry);
    });
  }
  return [...fused.values()].sort((a, b) => b.rrf - a.rrf);
}

// Parent-section expansion: take the best sections in fused order, whole, until
// the token budget is used up. A section that does not fit is skipped rather
// than cut, so the model never sees half a table.
function expandToSections(ranked, budgetTokens, guaranteed = 3) {
  const bySection = new Map();
  for (const doc of docs) {
    if (!bySection.has(doc.section)) bySection.set(doc.section, []);
    bySection.get(doc.section).push(doc);
  }
  const order = [];
  for (const hit of ranked) {
    if (!order.includes(hit.section)) order.push(hit.section);
  }
  // The sections behind the best few fused hits go in whatever they cost: a
  // retriever that finds the right chunk and then budgets its section away has
  // thrown away the one thing it got right. Everything after them competes for
  // what is left of the budget.
  const mustHave = new Set(order.slice(0, Math.max(0, guaranteed)));
  const picked = [];
  const used = [];
  let tokens = 0;
  for (const section of order) {
    const sectionDocs = bySection.get(section) || [];
    const cost = sectionDocs.reduce((n, d) => n + estimateTokens(d.text.length + d.section.length + 4), 0);
    const forced = mustHave.has(section) && tokens < budgetTokens * 2;
    if (!forced && tokens + cost > budgetTokens) continue;
    tokens += cost;
    used.push(section);
    for (const doc of sectionDocs) picked.push({ id: doc.id, section: doc.section, text: doc.text });
  }
  // Back into document order so the model reads the document the way it was
  // written, not in relevance order.
  const position = new Map(docs.map((d, i) => [d.id, i]));
  picked.sort((a, b) => position.get(a.id) - position.get(b.id));
  return { sections: used, context: picked, estimatedTokens: tokens };
}

function sections() {
  return [...new Set(docs.map((d) => d.section))];
}

// The whole document, in document order, each chunk keeping its heading. Used by
// `full` mode, which exists only so the comparison in ARCHITECTURE.md can be
// re-run.
const FULL_TEXT = docs.map((d) => `[${d.section}]\n${d.text}`).join('\n\n---\n\n');
const FULL_CHARS = FULL_TEXT.length;

// Gemini reports the exact prompt token count on every call, and the ledger
// records it. This estimate is only used to budget retrieval, so it errs high:
// four characters per token is the usual rule of thumb for English and it
// over-counts this document rather than under-counting it.
function estimateTokens(chars) {
  return Math.ceil(chars / 4);
}

const MAX_STUFF_TOKENS = Number(process.env.KB_MAX_STUFF_TOKENS || 50000);
const CONTEXT_TOKENS = Number(process.env.KB_CONTEXT_TOKENS || 4000);
const MODE = ['hybrid', 'bm25', 'full'].includes(process.env.KB_STRATEGY) ? process.env.KB_STRATEGY : 'hybrid';

function strategy() {
  return MODE;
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

function bm25Context(query, k = 6) {
  const { hits, context } = searchWithNeighbours(query, k);
  return {
    mode: 'bm25',
    hits,
    context,
    sections: [...new Set(hits.map((h) => h.section))],
    estimatedTokens: estimateTokens(context.reduce((n, c) => n + c.text.length + c.section.length, 0))
  };
}

// The hybrid retriever. `embed` is passed in rather than imported so this module
// stays a pure function of its inputs and the measurement can run it without a
// model call: hand it a null vector and it degrades to BM25 plus expansion.
async function hybridContext(query, { embed = null, k = 12, budgetTokens = CONTEXT_TOKENS, guaranteed = 3 } = {}) {
  const keyword = search(query, k);
  let queryVector = null;
  let embedUsage = null;
  let embedOut = null;
  if (typeof embed === 'function') {
    try {
      const out = await embed(query);
      embedOut = out || null;
      queryVector = out && out.vector ? out.vector : null;
      embedUsage = out && out.usage ? out.usage : null;
    } catch (err) {
      // A failed embedding call must not take the answer down with it: keyword
      // search and section expansion still work.
      queryVector = null;
      embedUsage = null;
      embedOut = null;
    }
  }
  const semantic = embeddingSearch(queryVector, k);
  const ranked = fuse([keyword, semantic]);
  const expanded = expandToSections(ranked, budgetTokens, guaranteed);
  return {
    mode: 'hybrid',
    hits: ranked.slice(0, 6).map((h) => ({ id: h.id, section: h.section, rrf: Number(h.rrf.toFixed(5)), ranks: h.ranks })),
    context: expanded.context,
    sections: expanded.sections,
    estimatedTokens: expanded.estimatedTokens,
    embedded: Boolean(queryVector),
    embedUsage,
    embedOut
  };
}

function contextText(context) {
  return context.map((c) => `[${c.section}]\n${c.text}`).join('\n\n---\n\n');
}

function stats() {
  return {
    chunks: docs.length,
    sections: sections().length,
    chars: FULL_CHARS,
    estimatedTokens: estimateTokens(FULL_CHARS),
    maxStuffTokens: MAX_STUFF_TOKENS,
    contextTokens: CONTEXT_TOKENS,
    strategy: strategy(),
    embeddings: { model: embeddings.model, dim: embeddings.dim, vectors: VECTORS.size }
  };
}

module.exports = {
  search,
  searchWithNeighbours,
  embeddingSearch,
  hybridContext,
  bm25Context,
  contextText,
  fullContext,
  strategy,
  stats,
  sections,
  estimateTokens,
  chunkCount: docs.length
};
