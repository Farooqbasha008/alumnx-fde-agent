'use strict';

// Runs the fixed question set against a deployment and records what came back.
// One HTTP turn per question, graded on the same patterns for every run, so a
// before/after comparison is like for like. Writes a JSON file you can diff.
//
//   BASE=https://... node scripts/eval-live.js eval/after.json

const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://alumnx-fde-agent-five.vercel.app';
const UID = process.env.EVAL_UID || 'u_evalrun1';
const out = process.argv[2] || 'eval/run.json';
// The fixed question set lives here so the runner is one file. 'required' is a list of
// alternatives: the answer must match one pattern from every group.
const set = require('./eval-set.json');
const only = (process.env.IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const pause = Number(process.env.PAUSE_MS || 8000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function grade(answer, required) {
  const text = String(answer || '').toLowerCase();
  const missing = [];
  for (const group of required) {
    const ok = group.some((pattern) => new RegExp(pattern, 'i').test(text));
    if (!ok) missing.push(group[0]);
  }
  return { passed: missing.length === 0, missing };
}

async function ask(question) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const started = Date.now();
    const res = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `alumnx_uid=${UID}` },
      body: JSON.stringify({ text: question })
    });
    const ms = Date.now() - started;
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    // The deployment answers 429 when the upstream model key is rate limited.
    // Back off and try the same question again rather than recording a miss.
    if (res.status !== 429) return { status: res.status, data, ms };
    await sleep(20000);
  }
  return { status: 429, data: null, ms: 0 };
}

(async () => {
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
  const results = (previous && previous.results ? previous.results : []).filter(
    (r) => !only.length || !only.includes(r.id)
  );
  const todo = set.questions.filter((q) => !only.length || only.includes(q.id));
  for (const [i, q] of todo.entries()) {
    if (i) await sleep(pause);
    const { status, data, ms } = await ask(q.question);
    const message = (data && data.message) || {};
    const usage = message.usage || {};
    const answer = message.text || '';
    const graded = grade(answer, q.required);
    results.push({
      id: q.id,
      type: q.type,
      question: q.question,
      ok: status === 200,
      status,
      passed: status === 200 && graded.passed,
      missing: graded.missing,
      answer,
      sources: message.sources || [],
      intent: message.intent || null,
      inputTokens: usage.inputTokens || 0,
      outputTokens: usage.outputTokens || 0,
      cachedInputTokens: usage.cachedInputTokens || 0,
      costUsd: usage.costUsd || 0,
      ms
    });
    process.stderr.write(`${q.id} ${results[results.length - 1].passed ? 'pass' : 'FAIL'} ${ms}ms\n`);
  }

  results.sort((a, b) => (a.id < b.id ? -1 : 1));
  const n = results.length;
  const mean = (key) => results.reduce((s, r) => s + (r[key] || 0), 0) / n;
  const factual = results.filter((r) => r.type !== 'refusal');
  const refusals = results.filter((r) => r.type === 'refusal');
  const summary = {
    base: BASE,
    uid: UID,
    at: new Date().toISOString(),
    questions: n,
    answered: results.filter((r) => r.ok).length,
    passed: results.filter((r) => r.passed).length,
    passedFactual: factual.filter((r) => r.passed).length,
    factualTotal: factual.length,
    passedRefusal: refusals.filter((r) => r.passed).length,
    refusalTotal: refusals.length,
    meanInputTokens: Math.round(mean('inputTokens')),
    meanOutputTokens: Math.round(mean('outputTokens')),
    meanCachedInputTokens: Math.round(mean('cachedInputTokens')),
    meanCostUsd: mean('costUsd'),
    totalCostUsd: results.reduce((s, r) => s + r.costUsd, 0),
    meanMs: Math.round(mean('ms')),
    results
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  const { results: _ignored, ...head } = summary;
  console.log(JSON.stringify(head, null, 2));
})();
