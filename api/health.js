'use strict';

const store = require('../lib/store');
const { json } = require('../lib/http');
const kb = require('../lib/kb');

module.exports = async function handler(req, res) {
  return json(res, 200, {
    ok: true,
    service: 'alumnx-fde-agent',
    store: store.USE_REDIS ? 'redis' : 'memory',
    gemini: Boolean(process.env.GEMINI_API_KEY),
    mcp: Boolean(process.env.ALUMNX_MCP_URL),
    answerModel: process.env.GEMINI_MODEL_ANSWER || 'gemini-3.8-flash',
    fastModel: process.env.GEMINI_MODEL_FAST || 'gemini-3.5-flash-lite',
    kbChunks: kb.chunkCount,
    time: new Date().toISOString()
  });
};
