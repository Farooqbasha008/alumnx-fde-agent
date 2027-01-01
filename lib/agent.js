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
const mcp = require('./mcp');
const { generate, generateJson, embedText, ANSWER_MODEL, FAST_MODEL } = require('./gemini');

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
Use only what is in the resume. Do not guess a skill that is not written there.
For years_experience: if the resume states a number of years, use that number exactly. Otherwise count from the earliest professional role to today, and never round down.`;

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

// Which context the answer model gets. The knowledge base is one small
// document, so the default is to send all of it: a retriever that misses a
// section cannot be argued with, and at this size the extra tokens cost a
// fraction of a cent. Above KB_MAX_STUFF_TOKENS the same module falls back to
// BM25 and this function follows it. lib/kb.js owns the threshold.
async function knowledgeContext(question, embedPromise) {
  if (kb.strategy() === 'full') {
    const full = kb.fullContext();
    return { mode: 'full', contextText: full.text, sections: full.sections, hits: [], estimatedTokens: full.estimatedTokens };
  }
  if (kb.strategy() === 'bm25') {
    const ctx = kb.bm25Context(question, 6);
    return {
      mode: 'bm25',
      contextText: kb.contextText(ctx.context),
      sections: ctx.sections,
      hits: ctx.hits,
      estimatedTokens: ctx.estimatedTokens
    };
  }
  // The question is embedded while the router is still deciding what to do with
  // it, so the embedding call hides under the routing call instead of adding
  // its latency to the answer.
  const embed = embedPromise ? () => embedPromise : embedText;
  const ctx = await kb.hybridContext(question, { embed });
  return {
    mode: 'hybrid',
    contextText: kb.contextText(ctx.context),
    sections: ctx.sections,
    hits: ctx.hits,
    estimatedTokens: ctx.estimatedTokens,
    embedded: ctx.embedded,
    embedOut: ctx.embedOut
  };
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

async function answerFromKb(question, history, embedPromise) {
  const ctx = await knowledgeContext(question, embedPromise);
  if (ctx.mode !== 'full' && !ctx.hits.length) {
    return {
      text: `I don't have that in what Alumnx has shared with me. ${SUPPORT_LINE}`,
      sources: [],
      usage: null,
      retrieved: []
    };
  }
  const framing =
    ctx.mode === 'full'
      ? `The complete knowledge base follows, section by section, with nothing filtered out. Its sections are: ${ctx.sections.join(' | ')}. If a fact is not in it, it is not there: do not fill the gap from general knowledge about AI courses or training companies.`
      : `Knowledge base excerpts follow, each with its section heading. The sections retrieved for this question are: ${ctx.sections.join(' | ')}. They are excerpts, not the whole document: if the answer is not in them, say you do not have that detail and give the contact line, rather than filling the gap from general knowledge about AI courses or training companies.`;
  const out = await generate({
    system: `${ANSWER_SYSTEM}\n\nContact line to use when the answer is not in the knowledge base: ${SUPPORT_LINE}`,
    messages: [
      ...historyForModel(history, 6),
      {
        role: 'user',
        text: `${framing}\n\n${ctx.contextText}\n\nCustomer question: ${question}`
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
  let sources = ctx.sections.slice(0, 3);
  const match = text.match(/\n?\s*Sources?:\s*(.+)$/i);
  if (match) {
    const cited = match[1]
      .split(/[,;|]/)
      .map((s) => s.replace(/\.$/, '').trim())
      .filter(Boolean);
    const checked = validSources(cited);
    if (checked.length) sources = checked.slice(0, 3);
    else if (ctx.mode === 'full') sources = [];
    text = text.replace(match[0], '').trim();
  }
  return {
    text,
    sources,
    usage: out,
    retrieved: ctx.mode === 'full'
      ? [{ mode: 'full', chunks: kb.chunkCount, estimatedTokens: ctx.estimatedTokens }]
      : ctx.hits.map((h) => ({ id: h.id, section: h.section, score: h.score, ranks: h.ranks })),
    embedOut: ctx.embedOut || null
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
// The portal states experience as free text ("Fresher", "0-3 yrs", "7+ yrs").
// Turning that into a number lets the ranking say whether a role is a realistic
// step for this candidate, which the portal's own score does not consider.
function experienceFloor(text) {
  const value = String(text || '').toLowerCase();
  if (!value) return null;
  if (value.includes('fresher')) return 0;
  const range = value.match(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/);
  if (range) return Number(range[1]);
  const plus = value.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (plus) return Number(plus[1]);
  const single = value.match(/(\d+(?:\.\d+)?)/);
  return single ? Number(single[1]) : null;
}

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

    // Blend three signals: the portal's own match percentage (when the tool
    // returns one), how many of the resume's skills appear in the posting, and
    // how well the title matches what was asked for.
    const portalScore = typeof job.portalMatch === 'number' ? job.portalMatch / 100 : null;

    // Experience fit: a role asking for seven years is not a match for someone
    // with three, whatever the portal scored it.
    const years = profile && typeof profile.years_experience === 'number' ? profile.years_experience : null;
    const floor = experienceFloor(job.experience);
    let experienceFit = 0.5;
    if (years !== null && floor !== null) {
      if (floor <= years) experienceFit = 1;
      else if (floor - years <= 1) experienceFit = 0.7;
      else experienceFit = 0.2;
    }

    // An internship is not a step for someone with real experience, whatever
    // the portal's keyword score says.
    const titleLower = String(job.title || '').toLowerCase();
    const internRole = /intern|trainee|unpaid|equity pool/.test(titleLower);
    const internPenalty = years !== null && years >= 2 && internRole ? 0.35 : 0;

    const score = (portalScore === null
      ? 0.5 * skillScore + 0.25 * titleScore + 0.25 * experienceFit
      : 0.4 * portalScore + 0.25 * skillScore + 0.25 * experienceFit + 0.1 * titleScore) - internPenalty;
    const reasons = [];
    if (internPenalty) reasons.push('Internship, below your level');
    if (typeof job.portalMatch === 'number') reasons.push(`Alumnx match ${job.portalMatch}%`);
    if (years !== null && floor !== null) {
      reasons.push(
        floor <= years
          ? 'Experience fits'
          : floor - years <= 1
            ? `Slight stretch (asks ${floor}+ yrs, you have ${years})`
            : `Stretch (asks ${floor}+ yrs, you have ${years})`
      );
    }
    if (matchedSkills.length) reasons.push(`Matches ${matchedSkills.slice(0, 4).join(', ')}`);
    if (titleScore > 0.3) reasons.push('Title matches your search');
    if (!reasons.length) reasons.push('Listed by the Alumnx jobs board');

    ranked.push({
      id: job.id,
      title: job.title,
      company: job.company,
      location: job.location,
      experience: job.experience || '',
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
      // match_jobs returns the portal's own match percentage, which is the
      // strongest signal available; search_jobs_by_resume is the documented
      // fallback if that tool is unavailable.
      jobs = await mcp.searchJobsByResume(resumeText, { topN: 10, tool: 'match_jobs' });
      if (!jobs.length) jobs = await mcp.searchJobsByResume(resumeText, { topN: 10 });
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

  // The question embedding is only needed for a knowledge-base question, but it
  // is cheap and the router takes longer than it does, so start it now and let
  // it hide under the routing call.
  const embedPromise = text ? embedText(text).catch(() => null) : null;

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
      result = await answerFromKb(routed.query, history, embedPromise);
      if (result.embedOut) push('embed', result.embedOut);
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
