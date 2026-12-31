# 2-3 minute explanation video: script and shot list

The brief asks for 2 to 3 minutes covering the customer's problem, the solution and the
architecture, and it scores 15 of the 100 points on how simply that is explained. Record it as a
screen recording with your own voice; the cut below is timed to land at about 2:40.

Speak normally, do not read this word for word. The beats matter, the phrasing should be yours.

## 0:00-0:20 — The problem (say it in the customer's words)

> Alumnx AI Labs sells training programs and runs a jobs board, and every one of those
> conversations starts in WhatsApp. Someone asks what the FDE Accelerator costs, whether there is a
> cohort they can join, whether placement support is worth it, and whether their resume fits any of
> the jobs on the board. Today a person answers that by hand.
>
> So I built the assistant that answers it, with three rules: it only answers from Alumnx's own
> knowledge base, it never invents a number, and it tells Alumnx what people are actually asking.

On screen: the chat, one real question about fees, the answer with the sources line underneath.

## 0:20-0:55 — Scope 1, the knowledge chat

> The knowledge base is the Alumnx overview document. At build time I cut it into 37 chunks that
> keep their section headings, and at question time a BM25 retriever picks the six best chunks plus
> the one after each, so a section is never cut in half. The answer model only ever sees those
> chunks and the recent conversation, and it is told to say "I don't have that" rather than guess.
>
> Every answer carries its sources, and every answer carries its price: the exact input and output
> tokens Gemini reports, priced from Google's published rates.

On screen: ask a question that is not in the knowledge base, show the refusal and the support line.
Then ask a real one, and point at "Sources:" and the token line under the bubble.

## 0:55-1:35 — Scope 2, resume to jobs

> The second job is the one a real FDE gets handed: take this resume, find the person a job.
>
> The resume is parsed in the browser, so the file never leaves the person's device, only the text
> does. The server reads the profile out of that text, calls search_jobs_by_resume on the Alumnx
> jobs board over MCP, and then does the part the portal cannot: it re-ranks what comes back by
> skill overlap and title match, drops duplicates, and shows each role with a fit percentage, the
> skills that matched and a link back to the portal.

On screen: attach a resume with the paperclip, let the cards appear, open one card to the portal.

## 1:35-2:05 — Scope 3, the dashboard

> Every model call writes a ledger row: stage, model, tokens in, tokens out, cost, latency. That is
> what the dashboard reads, so cost can be broken down by stage, by day and by conversation instead
> of being one opaque number.
>
> Feedback is collected two ways on purpose. The person can tap happy, neutral or not happy. If they
> do not, the agent labels the sentiment of the turn itself, and the dashboard keeps the two sources
> separate: human provided, and AI evaluated.

On screen: the dashboard, point at the category bars, the two sentiment columns, the token table.

## 2:05-2:35 — Decisions and limits

> Three decisions worth naming. No framework and no dependencies, because a live link that has to
> work on the third of January should not depend on a build step. BM25 instead of embeddings,
> because the corpus is one document and a vector store would add latency for no accuracy on this
> size. And a fallback model, because the big Flash models were returning 503 on my key and a chat
> that stalls is worse than a slightly smaller model.
>
> The honest limits: retrieval is lexical, so a paraphrase with no shared words can miss, and the
> job ranking does not read a posting for seniority or salary fit.

## 2:35-2:45 — Close

> It is one deployed link, one public repo, and the whole thing is a few hundred lines you can read
> in an afternoon. That is what I would hand a customer.

## Recording checklist

- 1440x900 or larger, browser at 100% zoom, no bookmarks bar, no other tabs visible.
- Clear the chat first so the sidebar looks tidy, then do the questions live.
- Do not show the .env file, the Vercel environment variables page, or the MCP link. Those are
  secrets; the brief scores how safely keys are handled.
- Upload to Drive or YouTube (unlisted) and put the link in the deliverables form.
