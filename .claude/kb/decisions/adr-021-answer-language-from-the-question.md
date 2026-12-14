---
title: "ADR-021: The answer language comes from the question, detected by script"
updated: 2026-12-13
status: accepted
---

# ADR-021 — The answer language comes from the question

## Context

`AskRequest.language` was required, and every channel had to produce one. The web client and
Muslim Tube both did it the same way: a three-item picker beside the question box, defaulting to
English.

The operator removed it from Muslim Tube on 2026-12-13, with the reason attached: *"remove the
focus from language, but if the question is asked in Urdu the response should be in Urdu."* A
picker makes a reader who has just typed a sentence in Urdu say so a second time, and the default
is wrong for exactly the readers least likely to change it.

That leaves the question of where the language comes from instead. Three options:

| Where | Cost | Gets Urdu right? |
|---|---|---|
| Ask the model | A round trip and a token budget on every question, before routing | Yes |
| Read it off the router | The router already rewrites the question "in the language it was written in", so the language is implicit in its output — but never stated, and the router runs *after* the request is validated | Yes, indirectly |
| Count the characters | A regex | Yes, except for one case |

Arabic and Urdu share a script, so counting characters cannot tell them apart on its own. Urdu
adds letters Arabic does not use — ک ہ ے and the retroflexes ٹ ڈ ڑ — and their presence is what
separates the two.

## Decision

`language` is **optional** on `AskRequest`, and when it is absent the schema fills it in from the
question with `detectLanguage`, a script-counting function in `packages/contracts/src/domain.ts`.
Resolution happens in the Zod transform, so everything downstream still receives a definite
language and no channel decides for itself what `undefined` means.

Muslim Tube sends no language. Telegram still sends one, because `/lang` is a standing preference
a reader set deliberately and a question typed in English does not revoke it.

Detection is **script detection, not language identification**. It reads characters, never words.
An English question is one whose Latin letters outnumber its Arabic-script ones, which keeps "what
does the hadith about نية mean" in English.

## Consequences

**Given up:**

- **Asking for an answer in a language you did not write in.** Someone who writes English and wants
  Urdu back can no longer say so on Muslim Tube. Telegram's `/lang` is the only place that remains.
  This is the operator's call and the reason the Telegram path was left alone.
- **Accuracy on mixed Arabic/Urdu text.** An Arabic question quoting a Persian or Urdu word with
  one of the marker letters is read as Urdu. Accepted: the reverse default — answering an Urdu
  reader in Arabic — is the worse outcome, and the known shape of the error is one word, not one
  sentence.
- **Transliteration.** "kya bhoolne se roza toot jata hai" is Latin script and comes back English.
  A model would have caught it. Nothing in the corpus is transliterated, so the evidence would have
  been retrieved in English regardless.

**Kept:** nothing in the agent, the retriever or the writer changed. They receive the same
`request.language` they always did.

**To revisit this**, the thing to measure is how often transliteration and mixed script actually
arrive. If either is common, detection moves from the schema to a model call inside the router,
which is already reading the question for other reasons.

## Related
[[adr-017-route-before-retrieving]] · [[channels]] · [[retrieval]]
