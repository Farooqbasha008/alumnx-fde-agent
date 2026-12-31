'use strict';

const store = require('../lib/store');
const { parseCookies, json, readBody } = require('../lib/http');

const VALUES = new Set(['happy', 'neutral', 'unhappy']);

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return json(res, 400, { error: 'bad_request' });
  }

  const { conversationId, messageId, value } = body;
  if (!conversationId || !messageId || !VALUES.has(value)) {
    return json(res, 400, { error: 'bad_request', message: 'conversationId, messageId and a valid value are required' });
  }

  const uid = parseCookies(req.headers.cookie).alumnx_uid || 'anonymous';
  const conversation = await store.getConversation(conversationId);
  if (!conversation) return json(res, 404, { error: 'not_found' });

  await store.recordFeedback({
    conversationId,
    messageId,
    value,
    source: 'human',
    uid,
    ts: new Date().toISOString()
  });

  return json(res, 200, { ok: true, value });
};
