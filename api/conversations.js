'use strict';

const store = require('../lib/store');
const { parseCookies, json } = require('../lib/http');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
  const uid = parseCookies(req.headers.cookie).alumnx_uid;
  if (!uid) return json(res, 200, { conversations: [] });
  const conversations = await store.listConversations(uid, 30);
  return json(res, 200, {
    conversations: conversations.map((c) => ({
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt,
      turns: c.turns
    }))
  });
};
