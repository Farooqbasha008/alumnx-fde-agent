'use strict';
// Local smoke test for the agent pipeline (no HTTP). Run:
//   node --env-file=.env.local scripts/smoke.js
const agent = require('../lib/agent');

async function main() {
  const questions = process.argv.slice(2).length
    ? process.argv.slice(2)
    : [
        'What does the AI FDE Accelerator cost and how long is it?',
        'Who is Vijender?',
        'Do you have a cohort starting in January?',
        'What is the prize in the FDE Talent Hunt?',
        'What is the capital of France?'
      ];

  for (const q of questions) {
    const started = Date.now();
    try {
      const out = await agent.runTurn({ text: q, history: [], resume: null });
      console.log(`\nQ: ${q}`);
      console.log(`   intent=${out.intent} category=${out.category} sentiment=${out.sentiment.label}`);
      console.log(`   A: ${out.text.replace(/\n/g, ' ').slice(0, 320)}`);
      console.log(`   tokens in/out=${out.usage.inputTokens}/${out.usage.outputTokens} cost=$${out.usage.costUsd.toFixed(6)} stages=${out.stages.map((s) => s.stage).join(',')} ${Date.now() - started}ms`);
      if (out.sources.length) console.log(`   sources: ${out.sources.join(' | ')}`);
    } catch (err) {
      console.log(`\nQ: ${q}\n   FAILED: ${err.message}`);
    }
  }
}

main();
