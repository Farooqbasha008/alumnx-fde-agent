'use strict';

const store = require('../lib/store');
const { parseCookies, json, readBody } = require('../lib/http');

// The same six quick reactions the chat offers. Nothing else is stored, so the
// reaction list can never grow into arbitrary content.
const EMOJI = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return json(res, 400, { error: 'bad_request' });
  }

  const { conversationId, messageId } = body;
  const emoji = body.emoji == null ? null : String(body.emoji);
  if (!conversationId || !messageId) {
    return json(res, 400, { error: 'bad_request', message: 'conversationId and messageId are required' });
  }
  if (emoji !== null && !EMOJI.has(emoji)) {
    return json(res, 400, { error: 'bad_emoji', message: 'That is not one of the offered reactions.' });
  }

  const uid = parseCookies(req.headers.cookie).alumnx_uid || 'anonymous';
  const conversation = await store.getConversation(conversationId);
  if (!conversation) return json(res, 404, { error: 'not_found' });
  if (conversation.uid && conversation.uid !== uid) return json(res, 404, { error: 'not_found' });

  // An empty emoji means "remove my reaction", so the newest entry is a removal.
  await store.recordReaction({
    conversationId,
    messageId,
    emoji: emoji || null,
    uid,
    ts: new Date().toISOString()
  });

  const entries = await store.readList(store.K.reactions, 5000);
  const summary = store.summariseReactions(entries, uid).get(messageId) || { reactions: [], myReaction: null };
  return json(res, 200, { ok: true, ...summary });
};
