'use strict';

// Retrieval measurement endpoint. Runs the retriever only, with no generation,
// over the fixed question set and reports whether the chunk that actually
// answers each question reached the context. That is the number a retrieval
// change has to move; accuracy on the whole agent is measured separately by
// scripts/eval-live.js.
//
//   GET /api/eval            -> every question
//   GET /api/eval?token=...  -> required when EVAL_TOKEN is set on the deployment

const kb = require('../lib/kb');
const embed = require('../lib/embed');
const { json } = require('../lib/http');

const SET = [
  { id: 'q01', gold: ['kb-008'], question: 'How much does the AI FDE Accelerator cost?' },
  { id: 'q02', gold: ['kb-008'], question: 'When does the next cohort start and when does it end?' },
  { id: 'q03', gold: ['kb-031', 'kb-036'], question: 'What do the top two people in the FDE Talent Hunt win?' },
  { id: 'q04', gold: ['kb-006'], question: 'Who founded Alumnx and what is his background?' },
  { id: 'q05', gold: ['kb-009'], question: 'What time are the live sessions and the daily assessment?' },
  { id: 'q06', gold: ['kb-034'], question: 'What is the deadline to submit the Talent Hunt deliverables?' },
  { id: 'q07', gold: ['kb-012'], question: 'Which week covers RAG and what are its dates?' },
  { id: 'q08', gold: ['kb-009'], question: 'If I want the version of the course that comes with interview help, what is the damage to my wallet?' },
  { id: 'q09', gold: ['kb-008'], question: 'I am a sales director with fifteen years in business and I have never written code. Is there anything for someone like me, and what would it set me back?' },
  { id: 'q10', gold: ['kb-009'], question: 'How much of my evening and afternoon does this eat up on a normal working day?' },
  { id: 'q11', gold: ['kb-014'], question: 'If I pay and finish the whole thing, am I assured of being hired somewhere?' },
  { id: 'q12', gold: ['kb-014'], question: 'How many people get into the one-on-one senior programme at a time?' },
  { id: 'q13', gold: [], question: 'Do you offer EMI or monthly instalments for the fee?' },
  { id: 'q14', gold: [], question: 'Do you have a scholarship for women returning to work after a break?' }
];

module.exports = async function handler(req, res) {
  const required = process.env.EVAL_TOKEN;
  if (required && (req.query.token || '') !== required) {
    return json(res, 403, { error: 'forbidden' });
  }
  const mode = kb.strategy();
  const indexed = await kb.ensureIndex();
  const rows = [];
  for (const q of SET) {
    const vector = indexed ? await embed.embedQuery(q.question) : null;
    const ctx = kb.hybridContext(q.question, vector, { maxSections: 4 });
    const hitIds = ctx.hits.map((h) => h.id);
    const sections = ctx.sections;
    const goldFound = q.gold.length
      ? q.gold.some((g) => hitIds.includes(g) || sections.includes(kb.sectionOf(g)))
      : null;
    rows.push({
      id: q.id,
      gold: q.gold,
      found: goldFound,
      sections,
      top: ctx.hits.slice(0, 4).map((h) => ({ id: h.id, section: h.section, bm25: h.bm25, dense: h.dense }))
    });
  }
  const answerable = rows.filter((r) => r.gold.length);
  return json(res, 200, {
    mode,
    embeddings: indexed,
    questions: rows.length,
    answerable: answerable.length,
    recall: answerable.filter((r) => r.found).length,
    rows
  });
};
