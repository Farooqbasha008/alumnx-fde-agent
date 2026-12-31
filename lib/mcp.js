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
  else if (payload.text) return [];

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
        raw: job
      };
    })
    .filter(Boolean);
}

// The MCP server documents the tool names but not their argument names, so each
// call tries the plausible shapes in order and keeps the first that returns
// jobs. That way a different schema costs one extra call instead of a broken
// feature.
async function callFirstWorking(toolName, argumentShapes) {
  let lastError = null;
  for (const args of argumentShapes) {
    try {
      const jobs = normaliseJobs(await callTool(toolName, args));
      if (jobs.length) return jobs;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  return [];
}

async function searchJobsByKeyword(query) {
  return callFirstWorking('search_jobs_by_keyword', [
    { query },
    { keyword: query },
    { q: query },
    { search: query }
  ]);
}

async function searchJobsByResume(resumeText, extra = {}) {
  return callFirstWorking('search_jobs_by_resume', [
    { resume_text: resumeText, ...extra },
    { resume: resumeText },
    { resumeText },
    { text: resumeText },
    { content: resumeText }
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
  reset,
  isConfigured: () => Boolean(process.env.ALUMNX_MCP_URL)
};
