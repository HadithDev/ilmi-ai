# Urdu and Arabic answers, 2026-12-26

GLM 5.4, the live writer, against DeepSeek V4 Pro, its backup, on 19 Urdu and Arabic questions (16
that need hadith, 3 general), through the whole live pipeline after ADR-030. One run each, mode
`compare-ur-ar`.

| | GLM 5.4 (live) | DeepSeek V4 Pro |
|---|---|---|
| Answers with a stray foreign word | **0 of 19** (3 of 7 before) | 0 of 19 |
| First drafts sent back for one | 0 | 0 |
| First drafts that misquoted a hadith | 6 of 16 | **1 of 16** |
| Still misquoting when finished | 1, and the reader was told | 0 |
| Writing a concise answer, median | **1.7 s** | 3.1 s |
| Average seconds, whole answer | 16.2 | 15.4 |
| Average cost | $0.0088 | $0.0089 |
| Routed as expected | 19/19 | 19/19 |

The averages are pulled up by a few detailed answers. Four took 65 to 98 seconds, and in each the time went on
DeepSeek V4 Pro thinking at medium effort, as the writer or as the repairer. Repairs no longer think;
that change is not timed yet.

No stray word appeared in a first draft either, so it was the lower temperature that removed them. The
check has not had to act.

## Read by hand

- **Friday prayer, in Urdu, is answered**, with ten sources. It said "nothing found" that afternoon.
- **DeepSeek quotes more faithfully, and is looser elsewhere.** It answered an Arabic question on
  truthfulness in English. It called backbiting "a major sin" from sources that only define it. It
  often left out that the grading was not checked.
- **GLM stays closer to what the sources settle**: it said the texts define backbiting and do not state
  the ruling. Its Urdu has small slips of grammar.
- One repair written by GLM began a point with a false start about its reference number.

Decision: GLM stays the writer in every language, DeepSeek repairs. A writer per language is not worth
it on this evidence.

Read by a machine, not by a scholar or a native editor.
