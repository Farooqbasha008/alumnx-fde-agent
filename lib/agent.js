'use strict';

// The agent itself. One user turn goes through four small stages, each of which
// logs its own token usage:
//
//   1. route      - cheap model decides what kind of message this is
//   2. act        - answer from the knowledge base, or call the Alumnx Jobs MCP
//                   tools, or (for a resume) profile the resume then match jobs
//   3. write      - the answer model writes the WhatsApp reply in the customer's
//                   voice, grounded in whatever stage 2 returned
//   4. evaluate   - cheap model labels the sentiment of the turn, so the
//                   dashboard has a signal even when the user never taps
//                   a feedback button
//
// Keeping the stages separate is a deliberate choice: routing is cheap and
// deterministic, retrieval is local, and only the writing stage spends real
// tokens. It also means each stage can be measured and priced on its own.

const kb = require('./kb');
const embed = require('./embed');
const mcp = require('./mcp');
const { generate, generateJson, ANSWER_MODEL, FAST_MODEL } = require('./gemini');

const CATEGORIES = ['programs', 'fees', 'cohorts', 'placements', 'about', 'talent_hunt', 'jobs', 'other'];

const SUPPORT_LINE =
  'You can reach the Alumnx team directly on support@alumnx.com or +91 99490 14298.';

const ROUTER_SYSTEM = `You are the intent router of a WhatsApp assistant for Alumnx AI Labs, an AI training company in Hyderabad.

Classify the customer's latest message and return JSON only:
{
  "intent": "kb" | "jobs" | "smalltalk" | "out_of_scope",
  "query": "the message rewritten as a self-contained search query, keeping names and numbers",
  "category": "programs" | "fees" | "cohorts" | "placements" | "about" | "talent_hunt" | "jobs" | "other"
}

Rules:
- "kb" when the answer should come from Alumnx's own knowledge base: programs, curriculum, fees, cohorts, dates, founders, placements, the FDE Talent Hunt, contact details, career advice they publish.
- "jobs" when the customer wants to search the Alumnx jobs board for roles (for example "any AI engineer jobs in Hyderabad", "find data science roles").
- "smalltalk" for greetings, thanks, and short social messages that need no knowledge.
- "out_of_scope" for anything unrelated to Alumnx or jobs (weather, other companies, coding help).
- "query" must stand alone without the conversation history.`;

const ANSWER_SYSTEM = `You are the WhatsApp assistant for Alumnx AI Labs. You reply to customers the way a helpful member of the team would: short, warm, specific.

Ground rules:
- Answer only from the knowledge base excerpts you are given. If they do not contain the answer, say plainly that you do not have that detail, then give the contact line you were given.
- Never invent fees, dates, cohort timings, names, statistics or placement claims.
- Never promise a job, a salary or an outcome. Alumnx does not guarantee jobs.
- Keep it to 2 to 4 short sentences. Plain text, WhatsApp tone. No headings, no tables, no long bullet lists.
- If the customer asks about several things, answer the main one and offer to go deeper.
- Finish with one line: "Sources: " followed by the section names you actually used, separated by commas. If you did not use the knowledge base, omit the line.
- Reply in the customer's language if they write in Hindi or Tamil; otherwise English.`;

const JOB_INTRO_SYSTEM = `You write one short WhatsApp message introducing job search results from the Alumnx AI Labs jobs board.
- Two sentences maximum.
- Say how many roles were found and what they have in common, or say plainly that nothing matched and suggest a broader search.
- Never invent a role, company or salary. Use only the roles in the list you are given.
- No lists, no markdown: the roles are shown to the customer as cards underneath your message.`;

const RESUME_SYSTEM = `You read a resume and return JSON only:
{
  "name": "candidate name or empty string",
  "headline": "current or most recent role, short",
  "years_experience": number,
  "seniority": "junior" | "mid" | "senior" | "lead",
  "skills": ["up to 20 concrete skills, tools and technologies"],
  "domains": ["up to 6 domains, for example healthcare, fintech, ecommerce, developer tools"],
  "summary": "one sentence, factual, no adjectives"
}
Use only what is in the resume. Do not guess a skill that is not written there.`;

const SENTIMENT_SYSTEM = `You label the sentiment of a customer's latest message in a WhatsApp support chat, taking the assistant's reply into account.
Return JSON only: {"sentiment": "positive" | "neutral" | "negative", "confidence": 0.0 to 1.0, "reason": "at most 12 words"}
Judge the customer, not the assistant. A neutral information request is "neutral". Frustration, confusion, or a complaint is "negative". Thanks or clear satisfaction is "positive".`;

function trim(text, max) {
  const value = String(text || '').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function historyForModel(messages, limit = 8) {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-limit)
    .map((m) => ({ role: m.role, text: trim(m.text, 1200) }));
}

async function route(text, history) {
  const conversation = historyForModel(history, 6)
    .map((m) => `${m.role === 'user' ? 'Customer' : 'Assistant'}: ${m.text}`)
    .join('\n');
  const out = await generateJson({
    system: ROUTER_SYSTEM,
    messages: [
      {
        role: 'user',
        text: `${conversation ? `Conversation so far:\n${conversation}\n\n` : ''}Latest customer message: ${text}`
      }
    ],
    model: FAST_MODEL(),
    maxOutputTokens: 300,
    label: 'route'
  });
  const json = out.json || {};
  const intent = ['kb', 'jobs', 'smalltalk', 'out_of_scope'].includes(json.intent) ? json.intent : 'kb';
  const category = CATEGORIES.includes(json.category) ? json.category : 'other';
  return { intent, category, query: trim(json.query || text, 300), usage: out };
}

// Which context the answer model gets.
//
// hybrid (default): keyword search and embeddings run in parallel, the two
// rankings are fused, the hits are expanded back to whole sections, and a
// reranker orders those sections before the answer model sees them. This is the
// mode that fixes vocabulary misses: the document says "hours per weekday" and
// the customer says "evenings".
// full: the whole document, used when the corpus is small enough (and as the
// fallback if embeddings are unavailable, so a broken index cannot turn every
// question into a refusal).
// bm25: keyword search alone, kept for comparison and for a corpus too large to
// embed cheaply.
async function knowledgeContext(question) {
  const mode = kb.strategy();

  if (mode === 'full') {
    const full = kb.fullContext();
    return {
      mode: 'full',
      candidates: [{ section: 'complete', text: full.text }],
      sections: full.sections,
      contextText: full.text,
      hits: [],
      estimatedTokens: full.estimatedTokens,
      usage: null
    };
  }

  if (mode === 'bm25') {
    const { hits, context } = kb.searchWithNeighbours(question, 6);
    return {
      mode: 'bm25',
      candidates: context.map((c) => ({ section: c.section, text: c.text })),
      sections: [...new Set(hits.map((h) => h.section))],
      contextText: context.map((c) => `[${c.section}]\n${c.text}`).join('\n\n---\n\n'),
      hits,
      estimatedTokens: kb.estimateTokens(context.reduce((n, c) => n + c.text.length + c.section.length, 0)),
      usage: null
    };
  }

  // hybrid
  let queryVector = null;
  try {
    const indexed = await kb.ensureIndex();
    if (indexed) queryVector = await embed.embedQuery(question);
  } catch (err) {
    queryVector = null;
  }

  if (!queryVector) {
    // No embeddings on this instance: answer from the whole document rather
    // than refuse. Same behaviour the deployment had before hybrid existed.
    const full = kb.fullContext();
    return {
      mode: 'full-fallback',
      candidates: [{ section: 'complete', text: full.text }],
      sections: full.sections,
      contextText: full.text,
      hits: [],
      estimatedTokens: full.estimatedTokens,
      usage: null
    };
  }

  const hybrid = kb.hybridContext(question, queryVector, { maxSections: 4 });
  if (!hybrid.sections.length) {
    const full = kb.fullContext();
    return {
      mode: 'full-fallback',
      candidates: [{ section: 'complete', text: full.text }],
      sections: full.sections,
      contextText: full.text,
      hits: [],
      estimatedTokens: full.estimatedTokens,
      usage: null
    };
  }
  return {
    mode: 'hybrid',
    candidates: hybrid.sections.map((section) => ({ section, text: kb.sectionText(section) })),
    sections: hybrid.sections,
    contextText: hybrid.contextText,
    hits: hybrid.hits,
    estimatedTokens: kb.estimateTokens(hybrid.chars),
    usage: null
  };
}

const RERANK_SYSTEM = `You rank candidate sections of one knowledge base by how likely each is to answer a customer's question.
Return JSON only: {"order": [1, 3, 2]} using the numbers given, most useful first.
Include every number you were given, each exactly once: this reorders the context, it does not remove any of it. Never invent a number.`;

// A reranker only earns its call when there is something to reorder. On this
// corpus the fused order is usually right; the cases that move are the ones
// where keyword and embedding search disagree.
async function rerankSections(question, candidates) {
  if (candidates.length < 2) return { candidates, usage: null };
  const out = await generateJson({
    system: RERANK_SYSTEM,
    messages: [
      {
        role: 'user',
        text: `Question: ${question}\n\n${candidates
          .map((c, i) => `${i + 1}. ${c.section}\n${String(c.text).slice(0, 700)}`)
          .join('\n\n')}`
      }
    ],
    model: FAST_MODEL(),
    maxOutputTokens: 100,
    label: 'rerank'
  });
  const order = out.json && Array.isArray(out.json.order) ? out.json.order : [];
  const seen = new Set();
  const ranked = [];
  for (const n of order) {
    const i = Number(n) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= candidates.length || seen.has(i)) continue;
    seen.add(i);
    ranked.push(candidates[i]);
  }
  // Anything the reranker left out keeps its fused position at the end, so a
  // bad ordering can cost precision but never recall.
  candidates.forEach((c, i) => {
    if (!seen.has(i)) ranked.push(c);
  });
  if (!ranked.length) return { candidates, usage: out };
  return { candidates: ranked, usage: out };
}

// A cited section is only kept if it is one the document actually has. That way
// the Sources line can never show a section that was invented, whether the
// context was the whole document or a handful of retrieved chunks.
function validSources(cited) {
  const known = kb.sections();
  const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').replace(/^[0-9]+\.[0-9]*\s*/, '').trim();
  const knownNorm = known.map((k) => ({ raw: k, norm: norm(k) }));
  const out = [];
  for (const c of cited) {
    const n = norm(c);
    if (!n) continue;
    const hit = knownNorm.find((k) => k.norm === n || k.norm.includes(n) || n.includes(k.norm));
    if (hit && !out.includes(hit.raw)) out.push(hit.raw);
  }
  return out;
}

async function answerFromKb(question, history) {
  const ctx = await knowledgeContext(question);
  if (!ctx.candidates.length) {
    return {
      text: `I don't have that in what Alumnx has shared with me. ${SUPPORT_LINE}`,
      sources: [],
      usage: null,
      rerankUsage: null,
      retrieved: []
    };
  }

  // The reranker only runs on the hybrid path: with the whole document there is
  // nothing to order, and with BM25 alone there is only one ranking.
  // The reranker is off by default. Measured on 31 Dec 2026 it reordered a
  // dates question towards the About section and cost accuracy the fused order
  // did not lose, so the fused order ships and KB_RERANK=1 brings the model
  // reranker back for comparison.
  const useRerank = ctx.mode === 'hybrid' && String(process.env.KB_RERANK || '') === '1';
  const reranked = useRerank
    ? await rerankSections(question, ctx.candidates)
    : { candidates: ctx.candidates, usage: null };
  const candidates = reranked.candidates;

  const wholeDocument = ctx.mode === 'full' || ctx.mode === 'full-fallback';
  const contextText = candidates
    .map((c) => (c.section === 'complete' ? c.text : `[${c.section}]\n${c.text}`))
    .join('\n\n---\n\n');
  const citedSections = wholeDocument ? ctx.sections : candidates.map((c) => c.section);

  const framing = wholeDocument
    ? `The complete knowledge base follows, section by section, with nothing filtered out. Its sections are: ${ctx.sections.join(' | ')}. If a fact is not in it, it is not there: do not fill the gap from general knowledge about AI courses or training companies.`
    : `Knowledge base sections follow, chosen for this question and ordered by relevance: ${citedSections.join(' | ')}. If the answer is not in them, say you do not have that detail rather than filling the gap from general knowledge.`;

  const out = await generate({
    system: `${ANSWER_SYSTEM}\n\nContact line to use when the answer is not in the knowledge base: ${SUPPORT_LINE}`,
    messages: [
      ...historyForModel(history, 6),
      {
        role: 'user',
        text: `${framing}\n\n${contextText}\n\nCustomer question: ${question}`
      }
    ],
    model: ANSWER_MODEL(),
    maxOutputTokens: 600,
    temperature: 0.25,
    label: 'answer'
  });
  // The model ends its answer with a "Sources:" line. Pull it out of the text so
  // the bubble does not show it twice, and keep only the sections it names that
  // the document actually contains.
  let text = out.text;
  let sources = citedSections.slice(0, 3);
  const match = text.match(/\n?\s*Sources?:\s*(.+)$/i);
  if (match) {
    const cited = match[1]
      .split(/[,;|]/)
      .map((s) => s.replace(/\.$/, '').trim())
      .filter(Boolean);
    const checked = validSources(cited);
    if (checked.length) sources = checked.slice(0, 3);
    else if (wholeDocument) sources = [];
    text = text.replace(match[0], '').trim();
  }
  return {
    text,
    sources,
    usage: out,
    rerankUsage: reranked.usage,
    mode: ctx.mode,
    retrieved: wholeDocument
      ? [{ mode: ctx.mode, chunks: kb.chunkCount, estimatedTokens: ctx.estimatedTokens }]
      : ctx.hits.map((h) => ({ id: h.id, section: h.section, bm25: h.bm25, dense: h.dense, rrf: h.rrf }))
  };
}

function tokensOf(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#. ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2);
}

// Rank the jobs the portal returns. The portal's own resume search is a good
// first pass; this adds a transparent score on top so the customer sees why a
// role is at the top, and so two roles that are the same job from two sources
// do not both appear.
function rankJobs(jobs, profile, queryText = '') {
  const skills = (profile && profile.skills ? profile.skills : []).map((s) => String(s).toLowerCase());
  const queryTokens = new Set(tokensOf(queryText));
  const seen = new Set();
  const ranked = [];

  for (const job of jobs) {
    const dedupeKey = `${job.title.toLowerCase()}|${job.company.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const haystack = `${job.title} ${job.description} ${job.skills.join(' ')}`.toLowerCase();
    const matchedSkills = skills.filter((skill) => skill && haystack.includes(skill));
    const skillScore = skills.length ? Math.min(1, matchedSkills.length / Math.min(skills.length, 8)) : 0;

    const titleTokens = tokensOf(job.title);
    const titleHits = titleTokens.filter((t) => queryTokens.has(t)).length;
    const titleScore = titleTokens.length ? Math.min(1, titleHits / titleTokens.length) : 0;

    const score = 0.6 * skillScore + 0.3 * titleScore + 0.1 * (job.url ? 1 : 0);
    const reasons = [];
    if (matchedSkills.length) reasons.push(`Matches ${matchedSkills.slice(0, 4).join(', ')}`);
    if (titleScore > 0.3) reasons.push('Title matches your search');
    if (!reasons.length) reasons.push('Listed by the Alumnx jobs board');

    ranked.push({
      id: job.id,
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url,
      score: Number(score.toFixed(3)),
      matchPercent: Math.round(Math.min(0.97, 0.35 + score * 0.6) * 100),
      matchedSkills: matchedSkills.slice(0, 6),
      reasons
    });
  }

  return ranked.sort((a, b) => b.score - a.score).slice(0, 6);
}

async function jobsForKeyword(query, history) {
  if (!mcp.isConfigured()) {
    return {
      text: `The jobs board connection is not configured on this deployment, so I cannot search it right now. ${SUPPORT_LINE}`,
      jobs: [],
      usage: null
    };
  }
  const jobs = await mcp.searchJobsByKeyword(query);
  const ranked = rankJobs(jobs, null, query);
  const intro = await generate({
    system: JOB_INTRO_SYSTEM,
    messages: [
      {
        role: 'user',
        text: `Customer asked: ${query}\nRoles found: ${ranked.length}\n${ranked
          .map((j) => `- ${j.title} at ${j.company}${j.location ? ` (${j.location})` : ''}`)
          .join('\n')}`
      }
    ],
    model: ANSWER_MODEL(),
    maxOutputTokens: 200,
    label: 'jobs_intro'
  });
  return { text: intro.text, jobs: ranked, usage: intro };
}

async function resumeTurn(resumeText, filename, history) {
  const profileOut = await generateJson({
    system: RESUME_SYSTEM,
    messages: [{ role: 'user', text: trim(resumeText, 12000) }],
    model: ANSWER_MODEL(),
    maxOutputTokens: 800,
    label: 'resume_profile'
  });
  const profile = profileOut.json || { skills: [], domains: [], summary: '' };

  let jobs = [];
  let jobsError = null;
  if (mcp.isConfigured()) {
    try {
      jobs = await mcp.searchJobsByResume(resumeText, { skills: profile.skills || [] });
    } catch (err) {
      jobsError = err.message;
    }
  } else {
    jobsError = 'ALUMNX_MCP_URL is not configured';
  }

  const ranked = rankJobs(jobs, profile, `${profile.headline || ''} ${(profile.skills || []).join(' ')}`);

  const writer = await generate({
    system: `${ANSWER_SYSTEM}\n\nYou are now looking at a resume the customer just uploaded. Introduce the job matches below in 2 to 4 sentences: what you read in the resume (role and strongest skills), then what the matches have in common. Do not list the jobs, they appear as cards. If there are no matches, say so and suggest widening the search.`,
    messages: [
      ...historyForModel(history, 4),
      {
        role: 'user',
        text: `Resume file: ${filename}\nProfile read from the resume: ${JSON.stringify(profile)}\nJobs found on the Alumnx board: ${ranked.length}\n${ranked
          .map((j) => `- ${j.title} at ${j.company} (${j.location}) - ${j.reasons.join('; ')}`)
          .join('\n')}${jobsError ? `\nNote: the jobs board call failed (${jobsError}); tell the customer the board is unavailable rather than inventing roles.` : ''}`
      }
    ],
    model: ANSWER_MODEL(),
    maxOutputTokens: 400,
    label: 'resume_intro'
  });

  // The answer prompt asks for a Sources line; a resume turn has no knowledge
  // base sections to cite, so drop it rather than showing an invented one.
  const cleanText = String(writer.text || '').replace(/\n?\s*Sources?:.*$/i, '').trim();

  return {
    text: cleanText,
    jobs: ranked,
    profile,
    sources: [],
    usage: writer,
    extraUsage: [profileOut],
    jobsError
  };
}

async function evaluateSentiment(userText, history = []) {
  const recent = historyForModel(history, 4)
    .map((m) => `${m.role === 'user' ? 'Customer' : 'Assistant'}: ${m.text}`)
    .join('\n');
  const out = await generateJson({
    system: SENTIMENT_SYSTEM,
    messages: [
      {
        role: 'user',
        text: `${recent ? `Recent turns:\n${recent}\n\n` : ''}Customer's latest message: ${trim(userText, 800)}`
      }
    ],
    model: FAST_MODEL(),
    maxOutputTokens: 120,
    label: 'sentiment'
  });
  const json = out.json || {};
  const sentiment = ['positive', 'neutral', 'negative'].includes(json.sentiment) ? json.sentiment : 'neutral';
  return {
    sentiment,
    confidence: typeof json.confidence === 'number' ? json.confidence : null,
    reason: trim(json.reason || '', 80),
    usage: out
  };
}

function usageEntry(stage, out) {
  if (!out) return null;
  return {
    stage,
    model: out.model,
    inputTokens: out.usage.inputTokens,
    cachedInputTokens: out.usage.cachedInputTokens || 0,
    outputTokens: out.usage.outputTokens,
    costUsd: out.costUsd,
    latencyMs: out.latencyMs,
    ts: new Date().toISOString()
  };
}

// One full turn: history in, one assistant message plus a usage ledger out.
async function runTurn({ text, history, resume }) {
  const stages = [];
  const push = (name, out) => {
    const entry = usageEntry(name, out);
    if (entry) stages.push(entry);
  };

  // Sentiment is independent of the answer, so it runs alongside the answer
  // stage instead of after it. That keeps a turn to roughly the latency of one
  // answer call rather than two.
  const sentimentPromise = evaluateSentiment(text, history).catch(() => ({
    sentiment: 'neutral',
    confidence: null,
    reason: 'evaluation unavailable',
    usage: null
  }));

  let result;
  let category = 'other';
  let intent = 'kb';

  if (resume && resume.text) {
    category = 'jobs';
    intent = 'resume';
    result = await resumeTurn(resume.text, resume.filename || 'resume', history);
    push('resume_write', result.usage);
    (result.extraUsage || []).forEach((u) => push('resume_profile', u));
  } else {
    const routed = await route(text, history);
    push('route', routed.usage);
    intent = routed.intent;
    category = routed.category;

    if (intent === 'jobs') {
      result = await jobsForKeyword(routed.query, history);
      push('jobs', result.usage);
    } else if (intent === 'smalltalk') {
      const out = await generate({
        system:
          'You are the WhatsApp assistant for Alumnx AI Labs. Reply to a short social message in one friendly sentence, and offer one concrete next step (ask about the FDE Accelerator, the Talent Hunt, or a job search). No facts, no promises.',
        messages: [...historyForModel(history, 4), { role: 'user', text }],
        model: ANSWER_MODEL(),
        maxOutputTokens: 120,
        label: 'smalltalk'
      });
      result = { text: out.text, sources: [], jobs: [], usage: out };
      push('smalltalk', out);
    } else if (intent === 'out_of_scope') {
      result = {
        text: `That one is outside what I can help with here. I can talk you through Alumnx's programs, the FDE Talent Hunt, or search the Alumnx jobs board for roles. ${SUPPORT_LINE}`,
        sources: [],
        jobs: [],
        usage: null
      };
    } else {
      result = await answerFromKb(routed.query, history);
      push('rerank', result.rerankUsage);
      push('answer', result.usage);
    }
  }

  const sentiment = await sentimentPromise;
  push('sentiment', sentiment.usage);

  const total = stages.reduce(
    (acc, s) => ({
      inputTokens: acc.inputTokens + s.inputTokens,
      cachedInputTokens: acc.cachedInputTokens + (s.cachedInputTokens || 0),
      outputTokens: acc.outputTokens + s.outputTokens,
      costUsd: acc.costUsd + s.costUsd
    }),
    { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 }
  );

  return {
    text: result.text,
    jobs: result.jobs || [],
    sources: result.sources || [],
    profile: result.profile || null,
    category,
    intent,
    stages,
    usage: { ...total, stages: stages.map((s) => s.stage) },
    sentiment: {
      label: sentiment.sentiment,
      confidence: sentiment.confidence,
      reason: sentiment.reason
    }
  };
}

module.exports = { runTurn, rankJobs, route, answerFromKb, evaluateSentiment, CATEGORIES };
