# Alumnx AI Labs — WhatsApp-style AI agent

An AI FDE Talent Hunt submission. One web app that answers questions from the Alumnx AI Labs
knowledge base, reads an uploaded resume, matches it against roles on the Alumnx jobs board
(over MCP), keeps conversation history across sessions, tracks the token cost of every model
call, collects feedback, evaluates sentiment itself, and shows all of it on an analytics
dashboard.

- Live app: https://alumnx-fde-agent-five.vercel.app
- Dashboard: https://alumnx-fde-agent-five.vercel.app/dashboard
- Submission answers: [DELIVERABLES.md](DELIVERABLES.md) · Video script: [VIDEO-SCRIPT.md](VIDEO-SCRIPT.md)
- Assembled walkthrough: `video/alumnx-demo.mp4` (2:57, narration over four screens; rebuild with `bash scripts/make-video.sh`)
- Architecture and design decisions: [ARCHITECTURE.md](ARCHITECTURE.md)

## What it does

**Scope 1 — knowledge-based chat.** The Alumnx overview document is 29 KB, about 7.6k tokens in 37
section-aware chunks. `lib/kb.js` retrieves rather than pastes: BM25 over the words in the question
plus Gemini embeddings, fused by reciprocal rank, and every hit expanded to its whole parent
section so a heading or a table row is never cut off. The chunk vectors are built once by
`scripts/build-embeddings.js` and committed in `kb/embeddings.json`, so only the question is
embedded per request. The model is told to say "not in the knowledge base" rather than guess, and
every answer lists the sections it actually used. Measured on the fixed 14-question set: 4,718
input tokens and $0.00140 a question against 8,157 and $0.00153 for pasting the whole document,
with the same 11 of 14 answers and better recall (12 of 12 gold sections against 10 of 12 for
keywords alone). `KB_STRATEGY=full` and `KB_STRATEGY=bm25` keep both older paths runnable for the
comparison in ARCHITECTURE.md.

The measurement is in the repo, not in a slide: `scripts/eval-retrieval.js` scores retrieval alone
against the question set, `scripts/eval-live.js` runs the same 14 questions against a deployment and
records pass rate, tokens, cost and latency, and `eval/local-hybrid.json` and `eval/local-full.json`
are the two runs behind the table in ARCHITECTURE.md.

**Scope 2 — resume and jobs.** The resume is parsed in the browser (pdf.js for PDF, mammoth for
DOCX), so the file itself never leaves the customer's device; only the extracted text is sent.
The server profiles the resume with the model, calls the Alumnx Jobs MCP server (`match_jobs`, with
`search_jobs_by_resume` as the fallback), then re-ranks what comes back on four signals: the
portal's own match percentage, how many of the resume's skills appear in the posting, whether the
stated experience is a realistic step for this candidate, and how well the title matches what was
asked for. Internships are pushed below anyone with two or more years. Duplicate roles are
collapsed and each card carries its fit percentage, the reasons for that ranking and a link back to
the portal. Results are never shown unchanged.

**Scope 3 — analytics, feedback, sentiment.** Every model call writes a ledger row with the exact
token counts Gemini reports, the model, the stage and the computed cost. Each answer carries three
feedback buttons (happy / neutral / not happy). Independently of that, the agent labels the
sentiment of every turn itself, and the dashboard keeps the two sources separate: *Human provided*
and *AI evaluated*.

## How to run

```bash
cp .env.example .env.local     # fill in the keys
node --env-file=.env.local scripts/dev-server.js
# open http://localhost:3000
```

Node 20 or newer. No build step and no runtime dependencies: the serverless functions use the
built-in `fetch`, and the browser files are plain ES2020. That is deliberate — every line that
runs in production is readable in the repository, and there is no dependency tree to audit.

### Environment variables

| Variable | What it is |
| --- | --- |
| `GEMINI_API_KEY` | Google AI Studio key. Server-side only. |
| `GEMINI_MODEL_ANSWER` | Answer model. Default `gemini-3.5-flash-lite`. |
| `GEMINI_MODEL_FAST` | Routing / sentiment model. Default `gemini-3.5-flash-lite`. |
| `GEMINI_MODEL_FALLBACK` | Used when the primary model 503s or stalls. Default `gemini-3.1-flash-lite`. |
| `ALUMNX_MCP_URL` | Personal Alumnx Jobs MCP endpoint. Read-only use. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | Redis over REST for conversations, ledger, feedback. Without them the app runs on in-process memory (fine for a local demo, not for production). |
| `USD_TO_INR` | Display-only conversion for the cost widget. |
| `DAILY_MESSAGE_CAP` / `HOURLY_MESSAGE_LIMIT` | Spend guards. |

## Layout

```
api/          serverless handlers: chat, feedback, conversations, analytics, health
lib/          agent stages (agent.js), retrieval (kb.js), Gemini client, MCP client, store, pricing
assets/       the chat client and the dashboard, plain JS + CSS
kb/           the source document and its generated chunks
scripts/      build-kb.js, dev-server.js, smoke.js
```

## Rules the brief set, and how this follows them

- **Resumes:** only a made-up resume and the author's own were used for testing. Files are parsed
  in the browser and are never stored; only extracted text reaches the server.
- **Keys:** every key lives in an environment variable. `.env.local` is gitignored, and nothing
  secret is in this repository or in the video.
- **Jobs portal:** only `search_jobs_by_keyword` and `search_jobs_by_resume` are called.
  `post_job` appears nowhere in the code.
- **Individual work:** solo entry.

## Cost model

Prices come from Google's published Gemini pricing page (checked 31 December 2026 and again on
1 January 2027, when the announced Flash change did not touch the two Lite models), stored with
effective dates in `lib/pricing.js` because Flash prices change on 1 January 2027. Cost per call is
`tokens / 1e6 × price`, using the token counts in the API's own `usageMetadata` — never an
estimate from character counts.

## Verified on the live link

- Fees question: correct cohort dates and both prices, cited to the right section, about $0.0013 a turn.
- Out-of-scope question: refused with the support line, no invented answer.
- Resume upload: a made-up PDF resume is parsed in the browser, profiled, matched against the real
  Alumnx jobs board over MCP, and returned as ranked cards with live apply links, for example
  "Forward Deployed Engineer – Agentic AI, Gurugram, Alumnx match 70%, experience fits" and
  "Senior AI Engineer, asks 7+ yrs, you have 3" pushed down for it.
- Dashboard: conversations, categories, human versus AI sentiment, token spend by stage and by day,
  and per-conversation rows, all read back from Redis across separate serverless instances.

## Known limits

- Retrieval is hybrid, not perfect. BM25 and embeddings are fused by rank and expanded to whole
  sections within a 4,000-token budget, which puts the right section in context for 12 of 12
  answerable questions on the fixed set. A question whose answer is spread across several distant
  sections can still miss, and a reranker is the next step once there is evidence it pays for
  itself at 37 chunks.
- Job ranking uses skill overlap and title match. It does not read a job description for seniority
  or salary fit.
- The free-tier Gemini key rate-limits under load; the app falls back to a second Lite model and
  returns a friendly retry message rather than a stack trace.
