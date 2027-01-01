'use strict';

// Token prices in USD per 1,000,000 tokens.
// Source: Google Gemini API pricing, https://ai.google.dev/gemini-api/docs/pricing
// checked 31 December 2026. Google has announced a Flash price change on
// 1 January 2027, so each model keeps a dated row and cost() picks the row that
// is in force at the time of the request. That way the dashboard stays honest
// either side of the change instead of quietly using a stale number.
// cachedInput is what a cached input token costs. Google bills cached input at
// 10% of the normal input rate on the Gemini 3 and 2.5 models (95% off on
// Gemini 4), so a prompt whose prefix repeats is much cheaper than its token
// count suggests. Source: https://ai.google.dev/gemini-api/docs/caching
const PRICES = [
  { model: 'gemini-3.8-flash', from: '2026-11-01', input: 0.75, output: 3.75, cachedInput: 0.075 },
  { model: 'gemini-3.8-flash', from: '2027-01-01', input: 1.5, output: 7.5, cachedInput: 0.15 },
  { model: 'gemini-3.6-flash', from: '2026-11-01', input: 0.75, output: 3.75, cachedInput: 0.075 },
  { model: 'gemini-3.6-flash', from: '2027-01-01', input: 1.5, output: 7.5, cachedInput: 0.15 },
  { model: 'gemini-3.5-flash-lite', from: '2026-11-01', input: 0.3, output: 2.5, cachedInput: 0.03 },
  { model: 'gemini-3.1-flash-lite', from: '2026-11-01', input: 0.25, output: 1.5, cachedInput: 0.025 },
  { model: 'gemini-2.5-flash-lite', from: '2026-01-01', input: 0.1, output: 0.4, cachedInput: 0.01 },
  { model: 'gemini-2.5-flash', from: '2026-01-01', input: 0.3, output: 2.5, cachedInput: 0.03 }
];

// Embeddings are input-only and priced per token of text. Google's page on
// 1 January 2027: gemini-embedding-001 $0.15 per 1M input tokens,
// gemini-embedding-2 $0.20. Same source URL as the chat rows above.
const EMBEDDINGS = {
  'gemini-embedding-001': 0.15,
  'gemini-embedding-2': 0.2
};

const FALLBACK = { input: 0.75, output: 3.75, cachedInput: 0.075 };

function priceFor(model, at = new Date()) {
  const stamp = at.toISOString().slice(0, 10);
  const rows = PRICES.filter((r) => r.model === model && r.from <= stamp);
  if (!rows.length) return { ...FALLBACK, estimated: true, pricedAs: null };
  const row = rows.sort((a, b) => (a.from < b.from ? 1 : -1))[0];
  return { input: row.input, output: row.output, cachedInput: row.cachedInput, estimated: false, pricedAs: row.model };
}

// promptTokenCount is the whole prompt, cachedInputTokens is the part of it the
// provider served from its cache. Only the uncached remainder is billed at the
// full input rate.
function costUsd(model, inputTokens = 0, outputTokens = 0, cachedInputTokens = 0, at = new Date()) {
  const p = priceFor(model, at);
  const cached = Math.min(Math.max(0, cachedInputTokens), Math.max(0, inputTokens));
  const fresh = Math.max(0, inputTokens - cached);
  return (
    (fresh / 1e6) * p.input +
    (cached / 1e6) * p.cachedInput +
    (outputTokens / 1e6) * p.output
  );
}

function inr(usd) {
  const rate = Number(process.env.USD_TO_INR || 88);
  return usd * rate;
}

function embeddingCostUsd(model, inputTokens = 0) {
  const rate = EMBEDDINGS[model] != null ? EMBEDDINGS[model] : 0.15;
  return (Math.max(0, inputTokens) / 1e6) * rate;
}

module.exports = { embeddingCostUsd, EMBEDDINGS, PRICES, priceFor, costUsd, inr };
