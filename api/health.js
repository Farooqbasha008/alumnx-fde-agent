'use strict';

const store = require('../lib/store');
const { json } = require('../lib/http');
const kb = require('../lib/kb');
const { ANSWER_MODEL, FAST_MODEL, EMBED_MODEL } = require('../lib/gemini');

module.exports = async function handler(req, res) {
  return json(res, 200, {
    ok: true,
    service: 'alumnx-fde-agent',
    store: store.USE_REDIS ? 'redis' : 'memory',
    gemini: Boolean(process.env.GEMINI_API_KEY),
    mcp: Boolean(process.env.ALUMNX_MCP_URL),
    answerModel: ANSWER_MODEL(),
    fastModel: FAST_MODEL(),
    kbChunks: kb.chunkCount,
    kbStrategy: kb.stats().strategy,
    kbContextTokens: kb.stats().contextTokens,
    embedModel: EMBED_MODEL(),
    embedVectors: kb.stats().embeddings.vectors,
    time: new Date().toISOString()
  });
};
