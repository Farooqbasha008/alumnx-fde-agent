'use strict';

// Storage layer. Production uses Upstash Redis over its REST API (no client
// library, one fetch per command). When the Redis env vars are absent the same
// API is served from process memory so the app can be run and reviewed locally
// without any account. Everything the app persists goes through here:
// conversations, the token ledger, feedback, sentiment and question categories.

const REST_URL = process.env.UPSTASH_REDIS_REST_URL;
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const USE_REDIS = Boolean(REST_URL && REST_TOKEN);

const memory = new Map();

function memGet(key) {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt < Date.now()) {
    memory.delete(key);
    return null;
  }
  return entry.value;
}

function memSet(key, value, ttlSeconds) {
  memory.set(key, { value, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  return 'OK';
}

function memCommand(args) {
  const [op, ...rest] = args;
  const name = String(op).toUpperCase();
  const key = rest[0];
  switch (name) {
    case 'GET':
      return memGet(key);
    case 'SET': {
      const ttl = String(rest[2] || '').toUpperCase() === 'EX' ? Number(rest[3]) : null;
      return memSet(key, rest[1], ttl);
    }
    case 'DEL':
      return memory.delete(key) ? 1 : 0;
    case 'INCR': {
      const next = Number(memGet(key) || 0) + 1;
      const prev = memory.get(key);
      memSet(key, String(next), prev && prev.expiresAt ? Math.max(1, (prev.expiresAt - Date.now()) / 1000) : null);
      return next;
    }
    case 'EXPIRE': {
      const entry = memory.get(key);
      if (!entry) return 0;
      entry.expiresAt = Date.now() + Number(rest[1]) * 1000;
      return 1;
    }
    case 'LPUSH':
    case 'RPUSH': {
      const list = memGet(key) || [];
      const values = rest.slice(1);
      if (name === 'LPUSH') values.reverse().forEach((v) => list.unshift(v));
      else values.forEach((v) => list.push(v));
      memSet(key, list);
      return list.length;
    }
    case 'LRANGE': {
      const list = memGet(key) || [];
      const start = Number(rest[1]);
      const stop = Number(rest[2]);
      const from = start < 0 ? Math.max(0, list.length + start) : start;
      const to = stop < 0 ? list.length + stop : stop;
      return list.slice(from, to + 1);
    }
    case 'LTRIM': {
      const list = memGet(key) || [];
      const start = Number(rest[1]);
      const stop = Number(rest[2]);
      const from = start < 0 ? Math.max(0, list.length + start) : start;
      const to = stop < 0 ? list.length + stop : stop;
      memSet(key, list.slice(from, to + 1));
      return 'OK';
    }
    case 'HSET': {
      const hash = memGet(key) || {};
      for (let i = 1; i < rest.length; i += 2) hash[rest[i]] = rest[i + 1];
      memSet(key, hash);
      return 1;
    }
    case 'HINCRBY': {
      const hash = memGet(key) || {};
      hash[rest[1]] = String(Number(hash[rest[1]] || 0) + Number(rest[2]));
      memSet(key, hash);
      return Number(hash[rest[1]]);
    }
    case 'HGETALL': {
      const hash = memGet(key) || {};
      return Object.entries(hash).flat();
    }
    case 'ZADD': {
      const zset = memGet(key) || [];
      const score = Number(rest[1]);
      const member = rest[2];
      const next = zset.filter((e) => e.member !== member);
      next.push({ member, score });
      memSet(key, next);
      return 1;
    }
    case 'ZREVRANGE': {
      const zset = (memGet(key) || []).slice().sort((a, b) => b.score - a.score);
      return zset.slice(0, Number(rest[2])).map((e) => e.member);
    }
    case 'ZCARD':
      return (memGet(key) || []).length;
    case 'ZREM': {
      const zset = memGet(key) || [];
      memSet(key, zset.filter((e) => e.member !== rest[1]));
      return 1;
    }
    default:
      throw new Error(`memory store: unsupported command ${name}`);
  }
}

async function cmd(...args) {
  if (!USE_REDIS) return memCommand(args);
  const res = await fetch(REST_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${REST_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
    cache: 'no-store'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`redis ${args[0]} failed: ${data.error || res.status}`);
  return data.result;
}

async function pipe(commands) {
  if (!USE_REDIS) return commands.map((c) => memCommand(c));
  const res = await fetch(`${REST_URL}/pipeline`, {
    method: 'POST',
    headers: { authorization: `Bearer ${REST_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(commands),
    cache: 'no-store'
  });
  const data = await res.json().catch(() => []);
  return data.map((row) => row.result);
}

const K = {
  convs: 'alumnx:convs',
  conv: (id) => `alumnx:conv:${id}`,
  msgs: (id) => `alumnx:conv:${id}:msgs`,
  usageConv: (id) => `alumnx:conv:${id}:usage`,
  usage: 'alumnx:usage',
  feedback: 'alumnx:feedback',
  reactions: 'alumnx:reactions',
  evals: 'alumnx:evals',
  questions: 'alumnx:questions',
  rateUser: (uid, hour) => `alumnx:rate:${uid}:${hour}`,
  rateDay: (day) => `alumnx:day:${day}`
};

const MAX_LIST = 5000;

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

async function createConversation(uid, title) {
  const id = newId('c');
  const now = new Date().toISOString();
  await pipe([
    ['HSET', K.conv(id), 'id', id, 'uid', uid, 'title', title || 'New chat', 'createdAt', now, 'updatedAt', now, 'turns', '0'],
    ['ZADD', K.convs, Date.now(), id]
  ]);
  return { id, uid, title: title || 'New chat', createdAt: now, updatedAt: now, turns: 0 };
}

async function getConversation(id) {
  const flat = await cmd('HGETALL', K.conv(id));
  if (!flat || !flat.length) return null;
  const obj = {};
  for (let i = 0; i < flat.length; i += 2) obj[flat[i]] = flat[i + 1];
  obj.turns = Number(obj.turns || 0);
  return obj;
}

async function listConversations(uid, limit = 30) {
  const ids = await cmd('ZREVRANGE', K.convs, 0, 99);
  if (!ids || !ids.length) return [];
  const rows = await Promise.all(ids.map((id) => getConversation(id)));
  return rows
    .filter((c) => c && (!uid || c.uid === uid))
    .slice(0, limit);
}

async function touchConversation(id, patch = {}) {
  const entries = [];
  const now = new Date().toISOString();
  entries.push(['HSET', K.conv(id), 'updatedAt', now]);
  if (patch.title) entries.push(['HSET', K.conv(id), 'title', patch.title]);
  if (patch.incrementTurns) entries.push(['HINCRBY', K.conv(id), 'turns', 1]);
  entries.push(['ZADD', K.convs, Date.now(), id]);
  await pipe(entries);
}

async function appendMessage(id, message) {
  await pipe([
    ['RPUSH', K.msgs(id), JSON.stringify(message)],
    ['LTRIM', K.msgs(id), -200, -1],
    ['HSET', K.conv(id), 'updatedAt', message.ts],
    ['ZADD', K.convs, Date.now(), id]
  ]);
}

async function getMessages(id) {
  const raw = await cmd('LRANGE', K.msgs(id), 0, -1);
  return (raw || []).map((row) => {
    try {
      return JSON.parse(row);
    } catch (err) {
      return null;
    }
  }).filter(Boolean);
}

async function recordUsage(convId, entry) {
  const payload = JSON.stringify(entry);
  await pipe([
    ['RPUSH', K.usageConv(convId), payload],
    ['RPUSH', K.usage, payload],
    ['LTRIM', K.usage, -MAX_LIST, -1]
  ]);
}

async function recordFeedback(entry) {
  await pipe([
    ['RPUSH', K.feedback, JSON.stringify(entry)],
    ['LTRIM', K.feedback, -MAX_LIST, -1]
  ]);
}

async function recordReaction(entry) {
  await pipe([
    ['RPUSH', K.reactions, JSON.stringify(entry)],
    ['LTRIM', K.reactions, -MAX_LIST, -1]
  ]);
}

// One reaction per person per message: the newest entry for a (message, person)
// pair wins, so changing or removing a reaction is just another entry. Counts
// are per emoji across people.
function summariseReactions(entries, uid) {
  const byMessage = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.messageId || !entry.uid) continue;
    let people = byMessage.get(entry.messageId);
    if (!people) {
      people = new Map();
      byMessage.set(entry.messageId, people);
    }
    const previous = people.get(entry.uid);
    if (!previous || String(entry.ts) >= String(previous.ts)) people.set(entry.uid, entry);
  }
  const out = new Map();
  for (const [messageId, people] of byMessage) {
    const counts = new Map();
    let mine = null;
    for (const entry of people.values()) {
      if (!entry.emoji) continue;
      counts.set(entry.emoji, (counts.get(entry.emoji) || 0) + 1);
      if (entry.uid === uid) mine = entry.emoji;
    }
    out.set(messageId, {
      reactions: [...counts.entries()].map(([emoji, count]) => ({ emoji, count })),
      myReaction: mine
    });
  }
  return out;
}

async function recordEval(entry) {
  await pipe([
    ['RPUSH', K.evals, JSON.stringify(entry)],
    ['LTRIM', K.evals, -MAX_LIST, -1]
  ]);
}

async function recordQuestion(entry) {
  await pipe([
    ['RPUSH', K.questions, JSON.stringify(entry)],
    ['LTRIM', K.questions, -MAX_LIST, -1]
  ]);
}

async function readList(key, limit = 2000) {
  const raw = await cmd('LRANGE', key, -limit, -1);
  return (raw || []).map((row) => {
    try {
      return JSON.parse(row);
    } catch (err) {
      return null;
    }
  }).filter(Boolean);
}

async function bumpRate(key, ttlSeconds) {
  const count = await cmd('INCR', key);
  if (count === 1) await cmd('EXPIRE', key, ttlSeconds);
  return count;
}

module.exports = {
  USE_REDIS,
  K,
  cmd,
  pipe,
  createConversation,
  getConversation,
  listConversations,
  touchConversation,
  appendMessage,
  getMessages,
  recordUsage,
  recordFeedback,
  recordReaction,
  summariseReactions,
  recordEval,
  recordQuestion,
  readList,
  bumpRate
};
