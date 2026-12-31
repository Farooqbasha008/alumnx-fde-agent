'use strict';

// Embeddings for the hybrid retriever.
//
// The knowledge base is 37 chunks, so the whole index is one batch call on the
// first question a serverless instance answers, and the vectors stay in module
// memory for the life of that instance. A query costs one small embedding call.
// If the embedding model is unavailable the caller falls back to keyword search
// alone rather than failing the turn.

const API_BASE = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const EMBED_MODEL = () => process.env.GEMINI_MODEL_EMBED || 'gemini-embedding-001';

const vectorCache = new Map();

function apiKey() {
  return process.env.GEMINI_API_KEY || '';
}

async function embedBatch(texts, taskType) {
  const key = apiKey();
  if (!key || !texts.length) return null;
  const body = {
    requests: texts.map((text) => ({
      model: `models/${EMBED_MODEL()}`,
      content: { parts: [{ text: String(text || '').slice(0, 8000) }] },
      taskType
    }))
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${API_BASE}/models/${EMBED_MODEL()}:batchEmbedContents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const vectors = (data.embeddings || []).map((e) => e.values || []);
    if (vectors.length !== texts.length || vectors.some((v) => !v.length)) return null;
    return vectors;
  } catch (err) {
    clearTimeout(timer);
    return null;
  }
}

// One call for the whole corpus. Cached per instance; a cold instance pays it
// once, and the cost is a few thousand embedding tokens, not a per-question one.
async function indexCorpus(entries) {
  const missing = entries.filter((e) => !vectorCache.has(e.id));
  if (missing.length) {
    const vectors = await embedBatch(
      missing.map((e) => `${e.section}\n${e.text}`),
      'RETRIEVAL_DOCUMENT'
    );
    if (!vectors) return false;
    missing.forEach((e, i) => vectorCache.set(e.id, vectors[i]));
  }
  return true;
}

async function embedQuery(text) {
  const vectors = await embedBatch([text], 'RETRIEVAL_QUERY');
  return vectors ? vectors[0] : null;
}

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

function vectorFor(id) {
  return vectorCache.get(id) || null;
}

module.exports = { indexCorpus, embedQuery, cosine, vectorFor, EMBED_MODEL };
