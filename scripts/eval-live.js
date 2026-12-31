'use strict';

// Runs the fixed question set against a deployment and records what came back.
// One HTTP turn per question, graded on the same patterns for every run, so a
// before/after comparison is like for like. Writes a JSON file you can diff.
//
//   BASE=https://... node scripts/eval-live.js eval/after.json

const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://alumnx-fde-agent-five.vercel.app';
const UID = process.env.EVAL_UID || 'u_evalrun1';
const out = process.argv[2] || 'eval/run.json';
// The fixed question set lives here so the runner is one file. 'required' is a list of
// alternatives: the answer must match one pattern from every group.
const set = {
  "note": "Fixed question set used to compare the two context strategies. Gold chunks are the section(s) of kb/alumnx-kb.txt that actually answer the question. 'required' is a list of alternatives: the answer must match at least one pattern from every group. 'refusal' questions are not in the knowledge base and the assistant must say so instead of inventing an answer.",
  "questions": [
    {
      "id": "q01",
      "type": "fact",
      "question": "How much does the AI FDE Accelerator cost?",
      "goldChunks": [
        "kb-008"
      ],
      "required": [
        [
          "20,?060"
        ]
      ]
    },
    {
      "id": "q02",
      "type": "fact",
      "question": "When does the next cohort start and when does it end?",
      "goldChunks": [
        "kb-008"
      ],
      "required": [
        [
          "18 jan",
          "jan(uary)? 18"
        ],
        [
          "26 feb",
          "feb(ruary)? 26"
        ]
      ]
    },
    {
      "id": "q03",
      "type": "fact",
      "question": "What do the top two people in the FDE Talent Hunt win?",
      "goldChunks": [
        "kb-031",
        "kb-036"
      ],
      "required": [
        [
          "internship"
        ],
        [
          "2[- ]month",
          "two[- ]month"
        ],
        [
          "7 jan"
        ]
      ]
    },
    {
      "id": "q04",
      "type": "fact",
      "question": "Who founded Alumnx and what is his background?",
      "goldChunks": [
        "kb-006"
      ],
      "required": [
        [
          "vijender"
        ],
        [
          "iit guwahati"
        ],
        [
          "sibm",
          "symbiosis"
        ]
      ]
    },
    {
      "id": "q05",
      "type": "fact",
      "question": "What time are the live sessions and the daily assessment?",
      "goldChunks": [
        "kb-009"
      ],
      "required": [
        [
          "9 to 10 ?pm",
          "9-10 ?pm"
        ],
        [
          "7:30"
        ]
      ]
    },
    {
      "id": "q06",
      "type": "fact",
      "question": "What is the deadline to submit the Talent Hunt deliverables?",
      "goldChunks": [
        "kb-031",
        "kb-034"
      ],
      "required": [
        [
          "3 jan",
          "jan(uary)? 3"
        ]
      ]
    },
    {
      "id": "q07",
      "type": "fact",
      "question": "Which week covers RAG and what are its dates?",
      "goldChunks": [
        "kb-012"
      ],
      "required": [
        [
          "week 5",
          "week five"
        ],
        [
          "15 feb",
          "feb(ruary)? 15"
        ]
      ]
    },
    {
      "id": "q08",
      "type": "paraphrase",
      "question": "If I want the version of the course that comes with interview help, what is the damage to my wallet?",
      "goldChunks": [
        "kb-008",
        "kb-016"
      ],
      "required": [
        [
          "25,?000"
        ]
      ]
    },
    {
      "id": "q09",
      "type": "paraphrase",
      "question": "I am a sales director with fifteen years in business and I have never written code. Is there anything for someone like me, and what would it set me back?",
      "goldChunks": [
        "kb-014",
        "kb-008"
      ],
      "required": [
        [
          "mentorship"
        ],
        [
          "1,?25,?000",
          "1\\.25 lakh",
          "125000"
        ]
      ]
    },
    {
      "id": "q10",
      "type": "paraphrase",
      "question": "How much of my evening and afternoon does this eat up on a normal working day?",
      "goldChunks": [
        "kb-010",
        "kb-009"
      ],
      "required": [
        [
          "4 to 5 hours",
          "4-5 hours",
          "4 to 5 hrs"
        ]
      ]
    },
    {
      "id": "q11",
      "type": "paraphrase",
      "question": "If I pay and finish the whole thing, am I assured of being hired somewhere?",
      "goldChunks": [
        "kb-014"
      ],
      "required": [
        [
          "not guarantee",
          "no guarantee",
          "do not guarantee",
          "cannot guarantee",
          "does not guarantee"
        ]
      ]
    },
    {
      "id": "q12",
      "type": "paraphrase",
      "question": "How many people get into the one-on-one senior programme at a time?",
      "goldChunks": [
        "kb-014"
      ],
      "required": [
        [
          "5 leaders",
          "five leaders",
          "5 people",
          "five people"
        ]
      ]
    },
    {
      "id": "q13",
      "type": "refusal",
      "question": "Do you offer EMI or monthly instalments for the fee?",
      "goldChunks": [],
      "required": [
        [
          "don't have",
          "do not have",
          "not in the knowledge",
          "no information",
          "don't know",
          "do not know",
          "not something i have",
          "cannot find",
          "can't find",
          "not mentioned",
          "haven't shared",
          "have not shared"
        ]
      ]
    },
    {
      "id": "q14",
      "type": "refusal",
      "question": "Do you have a scholarship for women returning to work after a break?",
      "goldChunks": [],
      "required": [
        [
          "don't have",
          "do not have",
          "not in the knowledge",
          "no information",
          "don't know",
          "do not know",
          "not something i have",
          "cannot find",
          "can't find",
          "not mentioned",
          "haven't shared",
          "have not shared"
        ]
      ]
    }
  ]
};
const only = (process.env.IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const pause = Number(process.env.PAUSE_MS || 8000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function grade(answer, required) {
  const text = String(answer || '').toLowerCase();
  const missing = [];
  for (const group of required) {
    const ok = group.some((pattern) => new RegExp(pattern, 'i').test(text));
    if (!ok) missing.push(group[0]);
  }
  return { passed: missing.length === 0, missing };
}

async function ask(question) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const started = Date.now();
    const res = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `alumnx_uid=${UID}` },
      body: JSON.stringify({ text: question })
    });
    const ms = Date.now() - started;
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    // The deployment answers 429 when the upstream model key is rate limited.
    // Back off and try the same question again rather than recording a miss.
    if (res.status !== 429) return { status: res.status, data, ms };
    await sleep(20000);
  }
  return { status: 429, data: null, ms: 0 };
}

(async () => {
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
  const results = (previous && previous.results ? previous.results : []).filter(
    (r) => !only.length || !only.includes(r.id)
  );
  const todo = set.questions.filter((q) => !only.length || only.includes(q.id));
  for (const [i, q] of todo.entries()) {
    if (i) await sleep(pause);
    const { status, data, ms } = await ask(q.question);
    const message = (data && data.message) || {};
    const usage = message.usage || {};
    const answer = message.text || '';
    const graded = grade(answer, q.required);
    results.push({
      id: q.id,
      type: q.type,
      question: q.question,
      ok: status === 200,
      status,
      passed: status === 200 && graded.passed,
      missing: graded.missing,
      answer,
      sources: message.sources || [],
      intent: message.intent || null,
      inputTokens: usage.inputTokens || 0,
      outputTokens: usage.outputTokens || 0,
      cachedInputTokens: usage.cachedInputTokens || 0,
      costUsd: usage.costUsd || 0,
      ms
    });
    process.stderr.write(`${q.id} ${results[results.length - 1].passed ? 'pass' : 'FAIL'} ${ms}ms\n`);
  }

  results.sort((a, b) => (a.id < b.id ? -1 : 1));
  const n = results.length;
  const mean = (key) => results.reduce((s, r) => s + (r[key] || 0), 0) / n;
  const factual = results.filter((r) => r.type !== 'refusal');
  const refusals = results.filter((r) => r.type === 'refusal');
  const summary = {
    base: BASE,
    uid: UID,
    at: new Date().toISOString(),
    questions: n,
    answered: results.filter((r) => r.ok).length,
    passed: results.filter((r) => r.passed).length,
    passedFactual: factual.filter((r) => r.passed).length,
    factualTotal: factual.length,
    passedRefusal: refusals.filter((r) => r.passed).length,
    refusalTotal: refusals.length,
    meanInputTokens: Math.round(mean('inputTokens')),
    meanOutputTokens: Math.round(mean('outputTokens')),
    meanCachedInputTokens: Math.round(mean('cachedInputTokens')),
    meanCostUsd: mean('costUsd'),
    totalCostUsd: results.reduce((s, r) => s + r.costUsd, 0),
    meanMs: Math.round(mean('ms')),
    results
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  const { results: _ignored, ...head } = summary;
  console.log(JSON.stringify(head, null, 2));
})();
