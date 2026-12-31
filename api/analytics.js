'use strict';

const store = require('../lib/store');
const { json } = require('../lib/http');
const { inr } = require('../lib/pricing');

function round(n, places = 4) {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });

  const [conversations, usage, questions, feedback, evals] = await Promise.all([
    store.listConversations(null, 100),
    store.readList(store.K.usage, 5000),
    store.readList(store.K.questions, 2000),
    store.readList(store.K.feedback, 2000),
    store.readList(store.K.evals, 2000)
  ]);

  const byStage = {};
  const byDay = {};
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  for (const row of usage) {
    inputTokens += row.inputTokens || 0;
    outputTokens += row.outputTokens || 0;
    costUsd += row.costUsd || 0;
    const stage = row.stage || 'other';
    byStage[stage] = byStage[stage] || { stage, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    byStage[stage].calls += 1;
    byStage[stage].inputTokens += row.inputTokens || 0;
    byStage[stage].outputTokens += row.outputTokens || 0;
    byStage[stage].costUsd += row.costUsd || 0;
    const day = String(row.ts || '').slice(0, 10);
    if (day) {
      byDay[day] = byDay[day] || { day, calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };
      byDay[day].calls += 1;
      byDay[day].inputTokens += row.inputTokens || 0;
      byDay[day].outputTokens += row.outputTokens || 0;
      byDay[day].totalTokens += (row.inputTokens || 0) + (row.outputTokens || 0);
      byDay[day].costUsd += row.costUsd || 0;
    }
  }

  const categories = {};
  for (const q of questions) {
    const key = q.category || 'other';
    categories[key] = (categories[key] || 0) + 1;
  }

  const humanFeedback = { happy: 0, neutral: 0, unhappy: 0 };
  for (const f of feedback) {
    if (humanFeedback[f.value] !== undefined) humanFeedback[f.value] += 1;
  }

  const aiSentiment = { positive: 0, neutral: 0, negative: 0 };
  for (const e of evals) {
    if (aiSentiment[e.sentiment] !== undefined) aiSentiment[e.sentiment] += 1;
  }

  // Per-conversation rows: the table at the bottom of the dashboard.
  const perConversation = conversations.map((c) => {
    const convUsage = usage.filter((u) => u.conversationId === c.id);
    const convEvals = evals.filter((e) => e.conversationId === c.id);
    const convFeedback = feedback.filter((f) => f.conversationId === c.id);
    const latestEval = convEvals[convEvals.length - 1];
    const tokens = convUsage.reduce((sum, u) => sum + (u.inputTokens || 0) + (u.outputTokens || 0), 0);
    const cost = convUsage.reduce((sum, u) => sum + (u.costUsd || 0), 0);
    return {
      id: c.id,
      title: c.title,
      turns: c.turns,
      updatedAt: c.updatedAt,
      tokens,
      costUsd: round(cost, 6),
      sentiment: latestEval ? latestEval.sentiment : null,
      feedback: convFeedback.length ? convFeedback[convFeedback.length - 1].value : null
    };
  });

  const humanTotal = humanFeedback.happy + humanFeedback.neutral + humanFeedback.unhappy;
  const aiTotal = aiSentiment.positive + aiSentiment.neutral + aiSentiment.negative;

  return json(res, 200, {
    generatedAt: new Date().toISOString(),
    totals: {
      conversations: conversations.length,
      messages: questions.length,
      modelCalls: usage.length,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: round(costUsd, 6),
      costInr: round(inr(costUsd), 4),
      avgCostPerMessageUsd: questions.length ? round(costUsd / questions.length, 6) : 0,
      storage: store.USE_REDIS ? 'redis' : 'memory'
    },
    categories: Object.entries(categories)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    sentiment: {
      human: { ...humanFeedback, total: humanTotal },
      ai: { ...aiSentiment, total: aiTotal }
    },
    stages: Object.values(byStage).map((s) => ({ ...s, costUsd: round(s.costUsd, 6) })),
    days: Object.values(byDay).sort((a, b) => (a.day < b.day ? -1 : 1)).map((d) => ({ ...d, costUsd: round(d.costUsd, 6) })),
    recentQuestions: questions.slice(-25).reverse().map((q) => ({
      text: q.text,
      category: q.category,
      intent: q.intent,
      ts: q.ts
    })),
    conversations: perConversation.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 25)
  });
};
