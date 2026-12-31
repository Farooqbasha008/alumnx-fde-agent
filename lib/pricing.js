'use strict';

// Token prices in USD per 1,000,000 tokens.
// Source: Google Gemini API pricing, https://ai.google.dev/gemini-api/docs/pricing
// checked 31 December 2026. Google has announced a Flash price change on
// 1 January 2027, so each model keeps a dated row and cost() picks the row that
// is in force at the time of the request. That way the dashboard stays honest
// either side of the change instead of quietly using a stale number.
const PRICES = [
  { model: 'gemini-3.8-flash', from: '2026-11-01', input: 0.75, output: 3.75 },
  { model: 'gemini-3.8-flash', from: '2027-01-01', input: 1.5, output: 7.5 },
  { model: 'gemini-3.6-flash', from: '2026-11-01', input: 0.75, output: 3.75 },
  { model: 'gemini-3.6-flash', from: '2027-01-01', input: 1.5, output: 7.5 },
  { model: 'gemini-3.5-flash-lite', from: '2026-11-01', input: 0.3, output: 2.5 },
  { model: 'gemini-3.1-flash-lite', from: '2026-11-01', input: 0.25, output: 1.5 },
  { model: 'gemini-2.5-flash-lite', from: '2026-01-01', input: 0.1, output: 0.4 },
  { model: 'gemini-2.5-flash', from: '2026-01-01', input: 0.3, output: 2.5 }
];

const FALLBACK = { input: 0.75, output: 3.75 };

function priceFor(model, at = new Date()) {
  const stamp = at.toISOString().slice(0, 10);
  const rows = PRICES.filter((r) => r.model === model && r.from <= stamp);
  if (!rows.length) return { input: FALLBACK.input, output: FALLBACK.output, estimated: true, pricedAs: null };
  const row = rows.sort((a, b) => (a.from < b.from ? 1 : -1))[0];
  return { input: row.input, output: row.output, estimated: false, pricedAs: row.model };
}

function costUsd(model, inputTokens = 0, outputTokens = 0, at = new Date()) {
  const p = priceFor(model, at);
  return (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output;
}

function inr(usd) {
  const rate = Number(process.env.USD_TO_INR || 88);
  return usd * rate;
}

module.exports = { PRICES, priceFor, costUsd, inr };
