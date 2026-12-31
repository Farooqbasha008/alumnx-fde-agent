'use strict';
// Retrieval-only comparison of the two context strategies, no model calls.
//
//   node scripts/eval-retrieval.js
//
// For every question in scripts/eval-set.json it asks: would the context we
// would have sent contain the chunk that actually answers the question?
// That is the whole of what a retriever can get wrong. Answer quality is a
// separate measurement and lives in scripts/eval-live.js.

const fs = require('fs');
const path = require('path');
const kb = require('../lib/kb');

const set = JSON.parse(fs.readFileSync(path.join(__dirname, 'eval-set.json'), 'utf8'));

function hasGold(chunkIds, goldIds) {
  return goldIds.some((id) => chunkIds.includes(id));
}

const rows = [];
let bm25Hits = 0;
let answerable = 0;
let bm25Chars = 0;

for (const q of set.questions) {
  const { hits, context } = kb.searchWithNeighbours(q.question, 6);
  const contextIds = context.map((c) => c.id);
  const contextChars = context.reduce((n, c) => n + c.section.length + c.text.length + 12, 0);
  bm25Chars += contextChars;
  const gold = q.goldChunks || [];
  const ok = gold.length ? hasGold(contextIds, gold) : true;
  if (gold.length) {
    answerable += 1;
    if (ok) bm25Hits += 1;
  }
  rows.push({
    id: q.id,
    type: q.type,
    ok,
    gold: gold.join(','),
    got: contextIds.slice(0, 10).join(','),
    topScore: hits.length ? hits[0].score : 0,
    bm25Chunks: context.length,
    bm25Chars: contextChars,
    fullChars: kb.fullContext().chars
  });
}

const full = kb.fullContext();

console.log('\nQuestion  type        gold        bm25-context has gold?  chunks  chars');
for (const r of rows) {
  console.log(
    `${r.id.padEnd(9)} ${r.type.padEnd(11)} ${r.gold.padEnd(11)} ${String(r.ok).padEnd(20)} ${String(r.bm25Chunks).padStart(6)} ${String(r.bm25Chars).padStart(6)}`
  );
  if (!r.ok) console.log(`          missed. retrieved: ${r.got}`);
}

const avgBm25 = Math.round(bm25Chars / rows.length);
console.log('\n--- summary -------------------------------------------------');
console.log(`questions                         ${rows.length} (${answerable} answerable, ${rows.length - answerable} not in the KB)`);
console.log(`bm25 section recall                ${bm25Hits}/${answerable}`);
console.log(`full-document section recall       ${answerable}/${answerable} (every section is always present)`);
console.log(`bm25 context, average              ${avgBm25} chars ~ ${kb.estimateTokens(avgBm25)} tokens`);
console.log(`full context, every question       ${full.chars} chars ~ ${full.estimatedTokens} tokens`);
console.log(`extra input tokens per question    ~ ${full.estimatedTokens - kb.estimateTokens(avgBm25)}`);
console.log(`strategy now                      ${kb.strategy()} (KB_MAX_STUFF_TOKENS=${kb.stats().maxStuffTokens})`);
console.log('');
