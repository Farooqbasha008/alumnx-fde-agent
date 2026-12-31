'use strict';

const { costUsd } = require('./pricing');

const API_BASE = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta';
// Model choice, in one place. Measured on 31 Dec 2026: the 3.7/3.8 Flash
// models were returning 503 (overloaded) on this key and 3.6 Flash returned an
// empty candidate, while the Flash-Lite models answered in about 0.6 s. A chat
// customer notices a stall more than they notice a slightly smaller model, so
// the default answer model is Flash-Lite and the fallback is the other Lite.
const ANSWER_MODEL = () => process.env.GEMINI_MODEL_ANSWER || 'gemini-3.5-flash-lite';
const FAST_MODEL = () => process.env.GEMINI_MODEL_FAST || 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = () => process.env.GEMINI_MODEL_FALLBACK || 'gemini-3.1-flash-lite';

class GeminiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
  }
}

function apiKey() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new GeminiError('GEMINI_API_KEY is not set', 500);
  return key;
}

// One place that talks to Gemini. Returns the text, the exact token counts the
// API reports, and the cost we computed from them, so every caller can log a
// ledger entry without doing any pricing maths itself.
async function generate(opts) {
  const {
    system,
    messages,
    model = ANSWER_MODEL(),
    temperature = 0.2,
    json = false,
    maxOutputTokens = 1200,
    timeoutMs = 30000,
    label = 'generate'
  } = opts;

  const body = {
    contents: messages.map((m) => ({
      role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(m.text || '') }]
    })),
    generationConfig: {
      temperature,
      maxOutputTokens,
      ...(json ? { responseMimeType: 'application/json' } : {})
    }
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const started = Date.now();
  const chain = [model, ...(opts.fallback === false ? [] : [FALLBACK_MODEL()])].filter(Boolean);
  let res = null;
  let usedModel = model;
  let lastError = null;
  // Two goes per model, then the fallback model. Gemini occasionally stalls or
  // returns 503 on a single call, and a stalled answer is the one failure a
  // chat customer actually notices.
  for (const candidate of chain) {
   usedModel = candidate;
   for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      res = await fetch(`${API_BASE}/models/${candidate}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.ok) break;
      lastError = new GeminiError(`Gemini ${res.status} (${label})`, res.status === 429 ? 429 : 502);
      if (res.status === 429) break;
    } catch (err) {
      clearTimeout(timer);
      lastError = new GeminiError(`Gemini request failed (${label}): ${err.message}`, 502);
    }
   }
   if (res && res.ok) break;
   if (res && res.status === 429) break;
  }
  if (!res || !res.ok) {
    throw lastError || new GeminiError(`Gemini request failed (${label})`, 502);
  }

  const raw = await res.text();
  if (!res.ok) {
    throw new GeminiError(`Gemini ${res.status} (${label}): ${raw.slice(0, 300)}`, res.status === 429 ? 429 : 502);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new GeminiError(`Gemini returned unreadable JSON (${label})`, 502);
  }

  const candidate = (data.candidates || [])[0] || {};
  const parts = (candidate.content && candidate.content.parts) || [];
  const text = parts.map((p) => p.text || '').join('').trim();
  const usage = data.usageMetadata || {};
  const inputTokens = usage.promptTokenCount || 0;
  const outputTokens = usage.candidatesTokenCount || 0;
  // Gemini caches a repeated prefix automatically. When the whole knowledge
  // base is in the prompt it is the same prefix on every turn, so this is the
  // number that says whether caching is actually happening. It is recorded as
  // an observation; the cost below is still computed at the full input rate,
  // which makes the ledger an upper bound rather than an undercount.
  const cachedInputTokens = usage.cachedContentTokenCount || 0;

  return {
    text,
    model: usedModel,
    label,
    finishReason: candidate.finishReason || null,
    usage: {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      totalTokens: usage.totalTokenCount || inputTokens + outputTokens
    },
    costUsd: costUsd(model, inputTokens, outputTokens),
    latencyMs: Date.now() - started
  };
}

// JSON-shaped answers: ask for application/json, then parse defensively.
async function generateJson(opts) {
  const out = await generate({ ...opts, json: true, temperature: opts.temperature ?? 0 });
  try {
    return { ...out, json: JSON.parse(stripFence(out.text)) };
  } catch (err) {
    return { ...out, json: null };
  }
}

function stripFence(text) {
  const trimmed = (text || '').trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').trim();
  }
  return trimmed;
}

async function listModels() {
  const res = await fetch(`${API_BASE}/models?pageSize=100`, {
    headers: { 'x-goog-api-key': apiKey() }
  });
  const data = await res.json();
  if (!res.ok) throw new GeminiError(`models.list ${res.status}: ${JSON.stringify(data).slice(0, 200)}`, res.status);
  return (data.models || []).map((m) => ({
    name: (m.name || '').replace('models/', ''),
    displayName: m.displayName,
    methods: m.supportedGenerationMethods || []
  }));
}

module.exports = { generate, generateJson, listModels, GeminiError, ANSWER_MODEL, FAST_MODEL };
