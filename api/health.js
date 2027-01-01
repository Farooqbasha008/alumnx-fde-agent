'use strict';

const store = require('../lib/store');
const { json } = require('../lib/http');
const kb = require('../lib/kb');
const { ANSWER_MODEL, FAST_MODEL, EMBED_MODEL } = require('../lib/gemini');
const { GEMINI_PROVIDER, GATEWAY_SAFE_MODE, RESUME_PROCESSING_ENABLED } = require('../lib/config');

module.exports = async function handler(req, res) {
  return json(res, 200, {
    ok: true,
    service: 'alumnx-fde-agent',
    store: store.USE_REDIS ? 'redis' : 'memory',
    gemini: GEMINI_PROVIDER === 'alumnx_gateway'
      ? Boolean(process.env.GEMINI_FDE_TALENT_HUNT_KEY)
      : Boolean(process.env.GEMINI_API_KEY),
    geminiProvider: GEMINI_PROVIDER,
    gatewaySafeMode: GATEWAY_SAFE_MODE,
    resumeProcessingEnabled: RESUME_PROCESSING_ENABLED,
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
