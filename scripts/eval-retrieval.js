'use strict';

// Checks the lexical (BM25) retriever on its own: for every factual question in
// the fixed set, is the gold chunk actually in the context the model would see?
// This is the retrieval half of the story; scripts/eval-live.js measures the
// answers the deployment gives.
//
//   node scripts/eval-retrieval.js
//
// Prints one line per question and a summary. Exit code 1 if any gold chunk is
// missed, so it can be used as a check.

const fs = require('fs');
const path = require('path');
const kb = require('../lib/kb');
const { embedText } = require('../lib/gemini');

const set = require('./eval-set.json');
const questions = set.questions.filter((q) => (q.goldChunks || []).length);

const K = Number(process.env.K || 6);
const MODE = process.env.MODE || 'both';

async function bm25(q) {
  const { hits, context } = kb.searchWithNeighbours(q.question, K);
  return { ids: context.map((c) => c.id), top: hits.map((h) => h.id), embedded: false };
}

async function hybrid(q) {
  const ctx = await kb.hybridContext(q.question, { embed: embedText });
  return { ids: ctx.context.map((c) => c.id), top: ctx.hits.map((h) => h.id), embedded: ctx.embedded };
}

(async () => {
  const modes = MODE === 'both' ? [['bm25', bm25], ['hybrid', hybrid]] : [[MODE, MODE === 'hybrid' ? hybrid : bm25]];
  const summary = [];
  for (const [name, run] of modes) {
    let inHits = 0;
    let inContext = 0;
    const rows = [];
    for (const q of questions) {
      const out = await run(q);
      const hit = q.goldChunks.some((id) => out.top.includes(id));
      const ctx = q.goldChunks.some((id) => out.ids.includes(id));
      if (hit) inHits += 1;
      if (ctx) inContext += 1;
      rows.push({ id: q.id, gold: q.goldChunks, top: out.top.slice(0, 4), hit, ctx, embedded: out.embedded });
    }
    if (modes.length > 1 || name === MODE) {
      for (const r of rows) {
        console.log(`${name} ${r.id} ${r.ctx ? 'ok  ' : 'MISS'} gold=${r.gold.join(',')} top=${r.top.join(',')}`);
      }
    }
    summary.push({ mode: name, questions: questions.length, inTop: inHits, inContext, misses: rows.filter((r) => !r.ctx).map((r) => r.id) });
  }
  console.log('');
  for (const s of summary) {
    console.log(`${s.mode}: gold chunk in the top hits ${s.inTop}/${s.questions}, in the context sent to the model ${s.inContext}/${s.questions}${s.misses.length ? ` (misses: ${s.misses.join(', ')})` : ''}`);
  }
  console.log(`chunks in the index: ${kb.stats().chunks}  configured strategy: ${kb.stats().strategy}`);
  const worst = Math.min(...summary.map((s) => s.inContext));
  process.exitCode = worst === questions.length ? 0 : 1;
})();
