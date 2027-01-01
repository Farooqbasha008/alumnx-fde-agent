# Architecture

```mermaid
flowchart TD
    U[Customer in the browser<br/>WhatsApp-style chat] -->|message| API[/POST /api/chat/]
    U -->|resume file| EX[pdf.js / mammoth<br/>extract text in the browser]
    EX -->|text only| API

    API --> R{Router<br/>Flash-Lite, JSON}
    R -->|kb| RET[Hybrid retrieval<br/>BM25 + embeddings<br/>parent-section expansion<br/>37 chunks, ~4.7k tokens sent]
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
| act | none / MCP | Retrieval is local and free of model calls apart from one small embedding: BM25 plus embeddings, fused and expanded to whole sections. Job search goes through the Alumnx MCP server, which is the source of truth for the jobs board. |
| write | Flash-Lite | Writes the WhatsApp reply from the retrieved sections or the job list. It is told to refuse rather than invent, and to cite the sections it used. |
| evaluate | Flash-Lite, JSON | Labels sentiment for every turn so the dashboard has a signal even when nobody taps a button. Runs in parallel with the answer. |

## Decisions and why

- **No framework, no build step.** Four serverless handlers, plain HTML/CSS/JS, and zero npm
  dependencies. For a two-week brief that has to work on a live link, a build step is one more
  thing that can break, and a dependency tree is one more thing nobody has time to audit. Every
  line that runs is in the repository.
- **Retrieval, hybrid, because the measurement says so.** The first version pasted the whole
  document into every prompt on the argument that at 7.6k tokens a retriever can only lose. It
  costs more than it needs to, and it lost one answer: with the whole document in the prompt the
  Talent Hunt answer dropped the 7 January results date, and with a retrieved context it kept it.
  The retriever is BM25 plus embeddings fused by reciprocal rank, expanded to whole parent
  sections. Measured on the same 14 questions the same day, it halves the prompt (4,718 tokens
  against 8,157) and costs $0.00140 a question against $0.00153 as billed. The billed gap is
  smaller than the token gap because Gemini caches the repeated document prefix automatically;
  when the cache misses, the gap is $0.00140 against $0.00226. The numbers and the caveats are in
  the retrieval section below.
- **Resume parsing in the browser.** It removes a file-upload endpoint, keeps the resume off the
  server entirely, and means the deployment never stores a document it does not need.
- **Re-rank the portal's results.** The brief says showing `search_jobs_by_resume` unchanged earns
  basic marks. The portal answers "which jobs mention these skills"; the re-ranker answers "which
  of these should this person open first". It blends the portal's own match percentage with skill
  overlap, an experience-fit check (the portal states "Fresher", "0-3 yrs", "7+ yrs" as free text,
  which is parsed and compared with the years in the resume) and title relevance, pushes
  internships below anyone with two or more years, collapses duplicates, and prints the reason on
  every card.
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

## Retrieval

The knowledge base is one document: `kb/alumnx-kb.txt`, 30,263 characters, 37 section-aware
chunks, about 7.6k tokens in 15 sections. The first version sent all of it with every question.
This version retrieves, and each part of the retriever earns its place:

- **BM25 over the chunks**, with a short synonym map, because the document says "Fee" and customers
  say "cost". On its own it puts the gold section in context for 10 of the 12 answerable questions.
- **Embeddings** (`gemini-embedding-001` at 256 dimensions, quantised to int8) for the questions whose words do not
  overlap the document's. The chunks are embedded once by `scripts/build-embeddings.js` and the
  vectors are committed in `kb/embeddings.json`, so the document side costs nothing per question
  and only the question is embedded at request time: about 20 tokens, roughly $0.000003. It lifts
  the gold-section recall to 12 of 12, and it is what catches "how much of my evening does this eat
  up" against a document that says "hours per weekday".
- **Reciprocal rank fusion**, not a tuned weight. A BM25 score and a cosine similarity are not on
  the same scale, and a weight is one more number nobody can defend later.
- **Parent-section expansion.** A hit is expanded to its whole section before the model sees it,
  because sections here run to seven chunks and a chunk without its heading or its table rows is
  the failure the first version had. The best three sections go in whatever they cost; the rest
  compete for `KB_CONTEXT_TOKENS` (default 4,000).
- **No reranker.** A rerank pass is another model call on every question and this document is 37
  chunks. It stays out of the path until it is measured to help.
- **A failed embedding call is not a failed answer.** If the embedding request errors, the turn
  continues on BM25 and section expansion alone.

### The measured comparison

Same 14 questions, same grader, same model (3.1 Flash-Lite), same day, local server:
`node scripts/eval-live.js` with the question set in `scripts/eval-set.json`, and
`node scripts/eval-retrieval.js` for the retrieval column on its own.

| | gold section in context | live answers | input tokens | cached | cost/question as billed | cost if the cache misses | mean latency |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 only, top 6 + next chunk | 10 of 12 | - | - | - | - | - | - |
| Hybrid + parent sections | 12 of 12 | 11 of 14 | 4,718 | 0 | $0.00140 | $0.00140 | 1.10 s |
| Whole document | cannot miss | 11 of 14 | 8,157 | 3,252 | $0.00153 | $0.00226 | 1.09 s |

Two things in that table are worth being plain about.

**The token saving is bigger than the bill saving.** Retrieval sends 42% fewer prompt tokens, but
the billed difference is 8%, because Gemini caches a repeated prompt prefix automatically and the
whole document is the same prefix on every question. The cache is best effort: it does not apply to
the first request in a window, it is billed per hour of storage, and it disappears the moment the
document changes. Design the cost around the token count, not around the cache, and treat the
cached rate as a discount when it lands. With no cache the gap is 47%.

**The pass rate is the same, and the misses are the grader's, not the retriever's.** Both designs
score 11 of 14 on this set: 9 of 12 answerable questions, and both refusals. q04 names the founder's
IIT Guwahati degree and omits the SIBM Pune MBA the grader wants; q05 says "9:00 PM to 10:00 PM"
where the grader accepts only "9 to 10 PM"; q07 asks which week covers RAG and the document covers
it in Week 4 (titled RAG) and again in Week 5, and the grader wants Week 5. On the question that
separates the two designs, q03, retrieval is better: it answers with the 7 January date that the
whole-document prompt dropped.

### What the sources say about the next step

The design at scale is this one plus a reranker and a larger context budget, not a return to
pasting. Evidence read on 31 December 2026: a six-setup comparison on 135 questions where evidence
recall ran 0.686 dense, 0.793 hybrid, 0.853 BM25 alone, 0.878 hybrid plus reranker and 0.895 with
parent sections (Prem Kumar R, LinkedIn); and Anthropic's contextual retrieval, which reports 49%
fewer failed retrievals, 67% with reranking. Chroma's "Context Rot" (14 July 2025) and the Long
Context vs RAG evaluation (arXiv 2501.01880) are the other two reasons the budget stays a budget.

Sources read for this section: Ashhar Akhlaque, "No fine-tuning, no RAG: what testing on real
patients told us" (LinkedIn, 17 Dec 2026) and "Why we replaced semantic search with scores we could
explain" (LinkedIn, 31 Dec 2026); Andrej Karpathy, "LLM Wiki" (gist.github.com/karpathy, 4 Apr
2026); Chroma, "Context Rot" (14 Jul 2025); arXiv 2501.01880, "Long Context vs. RAG for LLMs: An
Evaluation and Revisits"; Anthropic, "Introducing Contextual Retrieval" (19 Sep 2024); Gemini API
documentation on embeddings, file search and context caching; Google's Gemini API pricing page,
read on 1 January 2027 for the rates above.
