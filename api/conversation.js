'use strict';

const store = require('../lib/store');
const { parseCookies, json } = require('../lib/http');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
  const id = (req.query && req.query.id) || '';
  if (!id) return json(res, 400, { error: 'missing_id' });

  const conversation = await store.getConversation(id);
  if (!conversation) return json(res, 404, { error: 'not_found' });

  const uid = parseCookies(req.headers.cookie).alumnx_uid;
  if (uid && conversation.uid !== uid) return json(res, 404, { error: 'not_found' });

  const messages = await store.getMessages(id);
  const feedback = await store.readList(store.K.feedback, 2000);
  const byMessage = new Map(feedback.map((f) => [f.messageId, f.value]));
  const reactions = store.summariseReactions(await store.readList(store.K.reactions, 5000), uid);

  return json(res, 200, {
    conversation: { id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt },
    messages: messages.map((m) => ({
      ...m,
      feedback: m.role === 'assistant' ? byMessage.get(m.id) || m.feedback || null : m.feedback,
      reactions: (reactions.get(m.id) || {}).reactions || [],
      myReaction: (reactions.get(m.id) || {}).myReaction || null
    }))
  });
};
