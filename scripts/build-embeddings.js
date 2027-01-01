'use strict';

// Embeds every chunk of the knowledge base once and writes kb/embeddings.json.
// The file is committed, so the document side of the hybrid retriever costs
// nothing per question: only the question is embedded at request time.
//
//   node scripts/build-embeddings.js
//
// Re-run this whenever kb/chunks.json changes. It is the only step that needs a
// Gemini key at build time.

const fs = require('fs');
const path = require('path');

// .env.local is not read by the scripts automatically; the app gets its env from
// Vercel. Load it here so one command works on a fresh checkout.
const envPath = path.join(__dirname, '..', '.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

const chunks = require('../kb/chunks.json');
const { embedText, EMBED_MODEL } = require('../lib/gemini');

const DIM = 256;

const BATCH = 12;

(async () => {
  const model = EMBED_MODEL();
  const vectors = {};
  let dim = 0;
  let tokens = 0;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const slice = chunks.slice(i, i + BATCH);
    for (const chunk of slice) {
      const out = await embedText(`${chunk.section}\n${chunk.text}`, {
        taskType: 'RETRIEVAL_DOCUMENT',
        dim: DIM
      });
      // 256 dimensions, quantised to int8. Gemini's embedding model is trained so
      // that a prefix of the vector is still a usable embedding (Matryoshka), and
      // for ranking 256 dimensions is plenty. int8 keeps the committed file small
      // enough to read in a diff; kb.js scales it back up when it compares.
      vectors[chunk.id] = out.vector.map((v) => Math.max(-127, Math.min(127, Math.round(v * 127))));
      dim = out.vector.length;
      tokens += out.usage.inputTokens;
      process.stdout.write(`${chunk.id} `);
    }
  }
  const file = path.join(__dirname, '..', 'kb', 'embeddings.json');
  fs.writeFileSync(
    file,
    `${JSON.stringify({ model, dim, quantized: 'int8', builtAt: new Date().toISOString(), chunks: chunks.length, vectors })}\n`
  );
  console.log(`\nwrote ${file}: ${chunks.length} vectors, ${dim} dims, ${tokens} tokens embedded`);
})().catch((err) => {
  console.error('failed:', err.message);
  process.exit(1);
});
