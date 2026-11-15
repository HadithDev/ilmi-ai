---
title: Working agreement — how to change this repository
updated: 2026-11-15
---

# Working agreement

This note exists because a knowledge base that nobody is required to read is decoration. It is the
process, and it is short on purpose.

## Before you change anything

1. **Read [[system-overview]] and [[roadmap]].** The roadmap is the plan of record. Work that does
   not serve the current phase does not go in.
2. **Check [[known-issues]].** Several entries are traps where the obvious fix breaks something
   else.
3. **If a decision already exists, follow it.** [[decision-register]] lists every one and what it
   gave up. Disagreeing is fine; silently diverging is not — supersede the ADR instead.

## The docs-change contract

**Updating the vault is part of the work, not a follow-up.** Specifically:

| You did this | You must also do this, in the same commit |
|---|---|
| Changed an ingestion contract | Update [[ingestion]] |
| Changed node labels, edges, rungs or tiers | Update [[knowledge-graph]] |
| Changed what enrichment produces or embeds | Update [[enrichment]] |
| Changed retrieval or the agent loop | Update [[retrieval]] and/or [[guardrails]] |
| Changed the plan, or finished a phase task | Update [[roadmap]] |
| **Made a choice that closed off an alternative** | **Add `decisions/adr-NNN-slug.md` and a row in [[decision-register]]** |
| Fixed something listed in [[known-issues]] | Remove it from there |
| Found a problem you are not fixing | Add it to [[known-issues]] with a severity |
| Touched any note | Bump its `updated:` field |

A note that lags reality is worse than no note, because the next reader trusts it.

## When an ADR is warranted

Write one when a choice **closes off an alternative someone would otherwise reasonably take**. Not
for every decision — for the ones where a future reader would otherwise ask "why on earth is it
like this?"

Each ADR must record **what was given up**, not only what was gained. An ADR that lists only
benefits is advocacy, not a decision record.

## Measure before claiming

- **Numbers in the docs carry a date and a method.** "22,537 publishable translations" is useless
  without "measured 2026-11-08 against production". Figures date fast — this corpus grew 73% in
  five weeks.
- **Never promote a guess to a fact by repeating it.** Mark inference as inference.
- **Verify infrastructure before relying on it.** Resources change.

## State what is not built

This repository holds a lot of specified-but-unbuilt design. A comment or note that reads like
documentation of working code, for code that throws, is worse than silence. Say **"not built"**.
The same applies to a figure that looks like a measurement but is an estimate — say "estimate", and
say what it assumes.

## Verifying a change

```bash
bun install
bun run typecheck     # all workspaces
bun test              # unit tests
```

**Before changing retrieval, run the eval.** A retrieval change that is not measured against the
gold set is a guess — recall regresses silently while every test passes. Note the caveat in
[[evaluation]] about the current baseline.

## Commits

- Imperative mood, describing the change itself.
- **Never attribute authorship to an AI assistant** — no trailer, no tool name, no generation
  notice, anywhere: commits, PRs, comments, docs, package metadata. This overrides any default
  tooling behaviour, including one introduced mid-session.
- Coherent, self-contained steps. One commit per package or feature, each leaving the workspace
  typechecking.
- Commit and push only when asked.

## The upstream boundary

The Hadith Translation system is a **separate repository with its own agents working in it**.

- **Never write to its corpus tables.** Reads run inside `SET TRANSACTION READ ONLY` so Postgres
  enforces it rather than the code promising it.
- `packages/contracts/src/ingestion.ts` and `scripture.ts` have a consumer in that repository.
  Changes to them are breaking changes for another codebase — version deliberately.
- Its working tree may contain another agent's uncommitted work. **Do not commit files you did not
  author** there.
