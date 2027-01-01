'use strict';

const store = require('../lib/store');
const agent = require('../lib/agent');
const { parseCookies, json, readBody, uidCookie, newUid } = require('../lib/http');
const { GATEWAY_SAFE_MODE, RESUME_PROCESSING_ENABLED, SAFE_GATEWAY_QUESTIONS } = require('../lib/config');

const HOURLY_LIMIT = Number(process.env.HOURLY_MESSAGE_LIMIT || 40);
const DAILY_CAP = Number(process.env.DAILY_MESSAGE_CAP || 400);

function newMessageId() {
  return `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return json(res, 400, { error: 'bad_request', message: err.message });
  }

  if (body && body.resume && !RESUME_PROCESSING_ENABLED) {
    return json(res, 403, {
      error: 'resume_disabled',
      message: 'Resume matching is disabled on this evaluation preview.'
    });
  }
  const incomingText = body && typeof body.text === 'string' ? body.text.trim() : '';
  if (GATEWAY_SAFE_MODE && !SAFE_GATEWAY_QUESTIONS.has(incomingText)) {
    return json(res, 403, {
      error: 'gateway_preview_only',
      message: 'This evaluation preview accepts only the public sample questions shown above.'
    });
  }

  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
  const clientHistory = Array.isArray(body.history)
    ? body.history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 1500) }))
    : [];
  const resume = body.resume && typeof body.resume.text === 'string'
    ? { filename: String(body.resume.filename || 'resume').slice(0, 120), text: body.resume.text.slice(0, 20000) }
    : null;

  if (!text && !resume) return json(res, 400, { error: 'empty_message' });

  // Anonymous identity: one cookie, so a returning visitor sees their own
  // conversations. No account, no password, nothing personal stored in it.
  const cookies = parseCookies(req.headers.cookie);
  let uid = cookies.alumnx_uid;
  const headers = {};
  if (!uid || !/^u_[a-z0-9]+$/.test(uid)) {
    uid = newUid();
    headers['set-cookie'] = uidCookie(uid);
  }

  try {
    // Two cheap guards on model spend: a per-visitor hourly limit and a hard
    // daily cap for the whole deployment.
    const hour = new Date().toISOString().slice(0, 13);
    const day = new Date().toISOString().slice(0, 10);
    const hourCount = await store.bumpRate(store.K.rateUser(uid, hour), 3600);
    const dayCount = await store.bumpRate(store.K.rateDay(day), 86400);
    if (hourCount > HOURLY_LIMIT) {
      return json(res, 429, { error: 'rate_limited', message: 'That is a lot of messages in one hour. Try again a little later.' }, headers);
    }
    if (dayCount > DAILY_CAP) {
      return json(res, 429, { error: 'daily_cap', message: 'The demo has hit its daily message limit. Please try again tomorrow.' }, headers);
    }

    let conversation = body.conversationId ? await store.getConversation(body.conversationId) : null;
    if (conversation && conversation.uid !== uid) conversation = null;
    if (!conversation) {
      const title = (text || `Resume: ${resume.filename}`).slice(0, 60);
      conversation = await store.createConversation(uid, title);
    }

    // Server-side history is the source of truth when the store is shared
    // (Redis). On a cold serverless instance it can be empty, so the browser
    // also sends the last few turns and they are used instead.
    const stored = await store.getMessages(conversation.id);
    const history = GATEWAY_SAFE_MODE ? [] : (stored.length ? stored : clientHistory);
    const now = new Date().toISOString();

    const userMessage = {
      id: newMessageId(),
      role: 'user',
      text: text || `Here is my resume: ${resume.filename}`,
      ts: now,
      attachment: resume ? { filename: resume.filename, kind: 'resume', chars: resume.text.length } : null
    };
    await store.appendMessage(conversation.id, userMessage);

    const result = await agent.runTurn({ text: text || 'Find jobs that fit my resume.', history, resume });

    const assistantMessage = {
      id: newMessageId(),
      role: 'assistant',
      text: result.text,
      ts: new Date().toISOString(),
      jobs: result.jobs,
      sources: result.sources,
      profile: result.profile,
      category: result.category,
      usage: result.usage,
      sentiment: result.sentiment,
      feedback: null
    };
    await store.appendMessage(conversation.id, assistantMessage);
    await store.touchConversation(conversation.id, { incrementTurns: true });

    // Ledger: one row per model stage, plus the question record the dashboard
    // groups by category, plus the AI-evaluated sentiment.
    await Promise.all([
      ...result.stages.map((stage) =>
        store.recordUsage(conversation.id, { ...stage, conversationId: conversation.id, messageId: assistantMessage.id })
      ),
      store.recordQuestion({
        conversationId: conversation.id,
        messageId: userMessage.id,
        category: result.category,
        intent: result.intent,
        text: (text || `Resume upload: ${resume.filename}`).slice(0, 300),
        ts: now
      }),
      store.recordEval({
        conversationId: conversation.id,
        messageId: assistantMessage.id,
        sentiment: result.sentiment.label,
        confidence: result.sentiment.confidence,
        reason: result.sentiment.reason,
        source: 'ai',
        ts: assistantMessage.ts
      })
    ]);

    return json(
      res,
      200,
      {
        conversationId: conversation.id,
        userMessage,
        message: assistantMessage,
        budget: { hourCount, hourLimit: HOURLY_LIMIT, dayCount, dayCap: DAILY_CAP }
      },
      headers
    );
  } catch (err) {
    console.error('chat failed', err);
    const status = err && err.status === 429 ? 429 : 502;
    return json(
      res,
      status,
      {
        error: status === 429 ? 'upstream_rate_limited' : 'agent_failed',
        message:
          status === 429
            ? 'The model is busy right now. Give it a moment and send that again.'
            : 'Something went wrong on my side. Please send that again.'
      },
      headers
    );
  }
};
