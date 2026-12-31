# Architecture

```mermaid
flowchart TD
    U[Customer in the browser<br/>WhatsApp-style chat] -->|message| API[/POST /api/chat/]
    U -->|resume file| EX[pdf.js / mammoth<br/>extract text in the browser]
    EX -->|text only| API

    API --> R{Router<br/>Flash-Lite, JSON}
    R -->|kb| RET[BM25 retrieval<br/>37 chunks, top 6 + neighbours]
    RET --> ANS[Answer model<br/>grounded, cites sections]
    R -->|jobs| MCP1[MCP search_jobs_by_keyword]
    R -->|resume| PROF[Resume profile<br/>JSON: skills, domains, seniority]
    PROF --> MCP2[MCP search_jobs_by_resume]
    MCP1 --> RANK[Rank and dedupe<br/>skill overlap + title match]
    MCP2 --> RANK
    ANS --> OUT[Reply]
    RANK --> OUT
    R -->|smalltalk / out of scope| OUT

    R -.->|parallel| SENT[Sentiment model<br/>AI-evaluated]
    SENT --> LEDGER
    OUT --> LEDGER[(Redis<br/>messages, usage ledger,<br/>feedback, sentiment)]
    LEDGER --> DASH[/dashboard<br/>categories, sentiment split,<br/>tokens, cost/]
```

## The four stages

| Stage | Model | Why it exists |
| --- | --- | --- |
| route | Flash-Lite, JSON | Decides whether a message is a knowledge question, a job search, small talk or out of scope, and labels its category for analytics. Cheap, and it keeps the answer prompt focused. |
| act | none / MCP | Retrieval is local (BM25). Job search goes through the Alumnx MCP server, which is the source of truth for the jobs board. |
| write | Flash-Lite | Writes the WhatsApp reply from the retrieved sections or the job list. It is told to refuse rather than invent, and to cite the sections it used. |
| evaluate | Flash-Lite, JSON | Labels sentiment for every turn so the dashboard has a signal even when nobody taps a button. Runs in parallel with the answer. |

## Decisions and why

- **No framework, no build step.** Four serverless handlers, plain HTML/CSS/JS, and zero npm
  dependencies. For a two-week brief that has to work on a live link, a build step is one more
  thing that can break, and a dependency tree is one more thing nobody has time to audit. Every
  line that runs is in the repository.
- **BM25 over embeddings.** The knowledge base is one 30 KB document. Embeddings would add an API
  call, a vector store and latency to every question for little gain on a corpus this size. The
  chunker keeps section headings with their text so a hit is readable, and the retriever pulls the
  following chunk so a section is not cut in half. `lib/kb.js` documents the trade-off and the
  limit (paraphrases with no shared vocabulary).
- **Resume parsing in the browser.** It removes a file-upload endpoint, keeps the resume off the
  server entirely, and means the deployment never stores a document it does not need.
- **Re-rank the portal's results.** The brief says showing `search_jobs_by_resume` unchanged earns
  basic marks. The portal answers "which jobs mention these skills"; the re-ranker answers "which
  of these should this person open first", with a visible reason per card and duplicate roles
  collapsed.
- **Two sentiment sources, never merged.** Human taps and AI labels are stored with a `source`
  field and shown side by side. Merging them would hide exactly the thing the brief asks to
  distinguish.
- **A ledger, not a counter.** One row per model call (stage, model, tokens in/out, cost, latency)
  instead of a running total, so the dashboard can break cost down by stage, by day and by
  conversation, and so a wrong number can be traced to the call that produced it.
- **Model choice is measured, not assumed.** On 31 December 2026 the 3.7 and 3.8 Flash models
  returned 503 on this key and 3.6 Flash returned an empty candidate, while the Lite models
  answered in about 0.6 s. The app defaults to Lite and falls back to a second Lite model, with a
  single retry per model.
- **Spend guards.** A per-visitor hourly limit and a deployment-wide daily cap, both in Redis, so a
  public demo link cannot run up a bill.

## Data model (Redis)

```
alumnx:convs                  sorted set of conversation ids by last activity
alumnx:conv:<id>              hash: title, uid, createdAt, updatedAt, turns
alumnx:conv:<id>:msgs         list of message JSON (capped at 200)
alumnx:conv:<id>:usage        per-conversation token ledger
alumnx:usage                  global token ledger (capped at 5000 rows)
alumnx:feedback               human feedback, one row per tap
alumnx:evals                  AI-evaluated sentiment, one row per turn
alumnx:questions              category, intent and text per customer message
alumnx:rate:<uid>:<hour>      hourly rate limit
alumnx:day:<date>             daily spend guard
```

Identity is an anonymous cookie (`alumnx_uid`), so a returning visitor sees their own
conversations and nothing else. No account, no password, nothing personal in the cookie.

## Failure behaviour

- Gemini 503 or a stall: one retry on the same model, then the fallback model, then a friendly
  "send that again" message. The turn is never half-written: the user message and the assistant
  message are written together.
- MCP down: the agent says the jobs board is unavailable and gives the support line. It never
  invents roles.
- No Redis configured: the app still runs, on in-process memory, and the sidebar says so.
