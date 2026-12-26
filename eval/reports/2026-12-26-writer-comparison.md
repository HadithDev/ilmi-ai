# Writer comparison, 2026-12-26

GLM 5.4 against Kimi K3.1 Pro as the answer writer, through the whole live pipeline with the new
search (ADR-028), with `apps/server/src/ops/compare-models.ts`. 30 questions, one run each. The
2026-12-12 comparison is not usable for GLM: most of its answers were written by the fallback
(ADR-027). In this one every first draft was written by the model named.

| | Live | Candidate |
|---|---|---|
| Writer | GLM 5.4 | Kimi K3.1 Pro |
| Router and small talk | GLM 5.3 Flash | DeepSeek V4.1 Flash |
| Total cost | **$0.158** | $0.313 |
| Average cost per question | **$0.0053** | $0.0104 |
| Average seconds, whole answer | **5.7** | 8.9 |
| Writing a concise answer, median | **1.4 s** | 2.9 s |
| Writing a detailed answer, median | **3.8 s** | 12.8 s |
| Sent to the backup for a misquote | 4 | 4 |
| Private notes in the answer | 1 (Kimi, as the backup) | 2 |
| Routed as expected | 29/30 | 29/30 |

The routers differed on nothing: both called "how should I phrase a question to get a better answer
from you?" small talk, which is arguable. DeepSeek was no faster in front of an answer (0.7 s against
0.5 s), so the router stays.

## Read by hand

- Both writers stay inside the sources, say what is not covered, and give the grade with its caveat.
- **Kimi leaked** in "how do I write a polite email asking for leave?" and "what does sahih mean as a
  term?" (Urdu), and as the live backup in "hadith on kindness to parents" (Urdu).
- **GLM's slips:** a stray foreign token in 3 of its 7 finished Urdu and Arabic answers: "qualità",
  "رperPage" and "предостав", the last two in its rewrites of Kimi's answers. The first reading counted
  only one. Led to ADR-030.
- **A refusal that should have been an answer:** "What is the virtue of Friday prayer?" (Urdu, live)
  said the library had nothing. The likely cause, from the code: the second look found nothing new
  and its "none" replaced the first look's verdict, so accepted hadith were dropped. Fixed; the log
  does not record the first verdict, so this is inferred.

Not measured: anything against a gold set, and the Urdu and Arabic were not reviewed by a scholar.
