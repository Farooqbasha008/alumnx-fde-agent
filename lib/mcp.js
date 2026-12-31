'use strict';

// Minimal MCP client for the Alumnx Jobs server, over the Streamable HTTP
// transport. No SDK: one JSON-RPC POST per call, plus the session handshake the
// spec requires. The endpoint is a personal link and lives only in an
// environment variable.
//
// Read-only by design: this module exposes a generic callTool, and the agent
// only ever calls search_jobs_by_keyword and search_jobs_by_resume. post_job is
// never referenced anywhere in this codebase (see README, "Rules").

const PROTOCOL_VERSION = '2025-06-18';
let sessionId = null;
let rpcId = 0;
let toolCache = null;

function endpoint() {
  const url = process.env.ALUMNX_MCP_URL;
  if (!url) throw new Error('ALUMNX_MCP_URL is not set');
  return url;
}

async function post(payload, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(endpoint(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {})
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  const newSession = res.headers.get('mcp-session-id');
  if (newSession) sessionId = newSession;

  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  if (!text.trim()) return null;

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (!dataLines.length) return null;
    return JSON.parse(dataLines[dataLines.length - 1]);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

async function handshake() {
  if (sessionId) return;
  await post({
    jsonrpc: '2.0',
    id: ++rpcId,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'alumnx-fde-agent', version: '1.0.0' }
    }
  });
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

async function rpc(method, params) {
  await handshake();
  const response = await post({ jsonrpc: '2.0', id: ++rpcId, method, params });
  if (!response) return null;
  if (response.error) {
    const err = new Error(`MCP ${method} error: ${JSON.stringify(response.error).slice(0, 200)}`);
    err.rpcError = response.error;
    throw err;
  }
  return response.result;
}

async function listTools({ refresh = false } = {}) {
  if (toolCache && !refresh) return toolCache;
  const result = await rpc('tools/list', {});
  toolCache = (result && result.tools) || [];
  return toolCache;
}

function extractPayload(result) {
  if (!result) return null;
  if (result.structuredContent) return result.structuredContent;
  const content = result.content || [];
  const texts = content.filter((c) => c && c.type === 'text').map((c) => c.text);
  if (!texts.length) return null;
  const joined = texts.join('\n');
  try {
    return JSON.parse(joined);
  } catch (err) {
    return { text: joined };
  }
}

// Alumnx returns its results as a short markdown list rather than JSON:
//
//   1. **Forward Deployed Engineer - Agentic AI**
//      Mode: office | Location: Gurugram, India | Experience: Fresher
//      Match: 65%
//      Apply: https://alumnx.com/jobs/c82517c3
//
// Parsing it here keeps the rest of the app working with one job shape, and
// keeps the portal's own match percentage so the ranking can use it.
function parseJobText(text) {
  const jobs = [];
  const blocks = String(text || '').split(/\n(?=\s*\d+\.\s)/);
  for (const block of blocks) {
    const titleMatch = block.match(/^\s*\d+\.\s*\*\*(.+?)\*\*/m);
    if (!titleMatch) continue;
    const pick = (pattern) => {
      const m = block.match(pattern);
      return m ? m[1].trim() : '';
    };
    const url = pick(/Apply:\s*(\S+)/i);
    const locationLine = pick(/Location:\s*([^|\n]+)/i).replace(/\s*\|\s*$/, '').trim();
    const experience = pick(/Experience:\s*([^|\n]+)/i).replace(/\s*\|\s*$/, '').trim();
    const mode = pick(/Mode:\s*([^|\n]+)/i).replace(/\s*\|\s*$/, '').trim();
    const matchRaw = pick(/Match:\s*([^|\n]+)/i);
    const matchPercent = matchRaw ? Number(matchRaw.replace(/[^0-9.]/g, '')) || null : null;
    const company = pick(/Company:\s*([^|\n]+)/i);
    jobs.push({
      id: url || `${titleMatch[1]}-${locationLine}`,
      title: titleMatch[1].trim(),
      company,
      location: locationLine,
      description: [mode, experience].filter(Boolean).join(' | '),
      experience,
      mode,
      portalMatch: matchPercent,
      url,
      postedAt: null,
      skills: [],
      raw: block.trim()
    });
  }
  return jobs;
}

function toJobs(payload) {
  if (!payload) return [];
  if (payload.text) return parseJobText(payload.text);
  return normaliseJobs(payload);
}

async function callTool(name, args) {
  const result = await rpc('tools/call', { name, arguments: args || {} });
  if (result && result.isError) {
    const payload = extractPayload(result);
    throw new Error(`MCP tool ${name} returned an error: ${JSON.stringify(payload).slice(0, 200)}`);
  }
  return extractPayload(result);
}

// Job payloads vary in shape between MCP servers, so normalise what comes back
// into one internal shape instead of trusting a single key name.
function normaliseJobs(payload) {
  if (!payload) return [];
  let list = [];
  if (Array.isArray(payload)) list = payload;
  else if (Array.isArray(payload.jobs)) list = payload.jobs;
  else if (Array.isArray(payload.results)) list = payload.results;
  else if (Array.isArray(payload.data)) list = payload.data;
  else return [];

  return list
    .map((job) => {
      if (!job || typeof job !== 'object') return null;
      const title = job.title || job.job_title || job.role || job.name || '';
      const company = job.company || job.company_name || job.organisation || job.employer || '';
      const location = job.location || job.city || job.work_location || '';
      const description = job.description || job.job_description || job.summary || job.snippet || '';
      const url = job.url || job.link || job.apply_url || job.job_url || job.href || '';
      const id = job.id || job.job_id || url || `${title}-${company}`;
      if (!title && !url) return null;
      return {
        id: String(id),
        title: String(title),
        company: String(company),
        location: String(location),
        description: String(description),
        url: String(url),
        postedAt: job.posted_at || job.postedAt || job.created_at || null,
        skills: Array.isArray(job.skills) ? job.skills.map(String) : [],
        portalMatch: typeof job.match === 'number' ? job.match : null,
        raw: job
      };
    })
    .filter(Boolean);
}

// The documented tools take camelCase arguments; the extra shapes are a cheap
// guard in case the server changes its schema.
// The portal answers a keyword that matches nothing with a parameter error
// ("Invalid params: keyword is required") instead of an empty list, so that
// specific reply is read as "no matches" and passed back as an empty array.
function isNoMatchError(err) {
  const message = String((err && err.message) || '');
  return /keyword is required|no (jobs|results|matches) found/i.test(message);
}

async function callFirstWorking(toolName, argumentShapes) {
  let lastError = null;
  for (const args of argumentShapes) {
    try {
      const jobs = toJobs(await callTool(toolName, args));
      if (jobs.length) return jobs;
      lastError = null;
    } catch (err) {
      if (isNoMatchError(err)) return [];
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  return [];
}

// The portal's keyword search rejects anything longer than two words with the
// unhelpful message "keyword is required", so reduce a natural question to its
// two most meaningful words before calling it: "data scientist jobs in
// Bangalore" becomes "data scientist".
const FILLER = new Set([
  'a','an','the','any','some','all','job','jobs','role','roles','opening','openings','vacancy','vacancies',
  'position','positions','in','at','for','near','around','with','and','or','of','to','me','my','please',
  'show','find','search','looking','look','hiring','hire','work','working','remote','full','time','based'
]);

function shortKeyword(query) {
  const words = String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#. ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const meaningful = words.filter((w) => !FILLER.has(w));
  const chosen = (meaningful.length ? meaningful : words).slice(0, 2);
  return chosen.join(' ') || String(query || '').trim();
}

async function searchJobsByKeyword(keyword, topN = 8) {
  const short = shortKeyword(keyword);
  const shapes = short === keyword ? [] : [
    { keyword: short, topN },
    { keyword: short }
  ];
  return callFirstWorking('search_jobs_by_keyword', [
    ...shapes,
    { keyword, topN },
    { keyword },
    { query: keyword, topN },
    { query: keyword }
  ]);
}

async function searchJobsByResume(resumeText, { topN = 8, tool = 'search_jobs_by_resume' } = {}) {
  return callFirstWorking(tool, [
    { resumeText, topN },
    { resumeText },
    { resume_text: resumeText, topN },
    { resume: resumeText }
  ]);
}

function reset() {
  sessionId = null;
  toolCache = null;
}

module.exports = {
  listTools,
  callTool,
  searchJobsByKeyword,
  searchJobsByResume,
  normaliseJobs,
  parseJobText,
  shortKeyword,
  reset,
  isConfigured: () => Boolean(process.env.ALUMNX_MCP_URL)
};
