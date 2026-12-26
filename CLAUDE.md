# CLAUDE.md — Ilmi AI

Engineering guide for this repository.

> ## Read the docs first — they are the plan of record
>
> The knowledge base at [`.claude/kb/`](.claude/kb/index.md) is not reference material to consult
> when stuck. It is **what we agreed to build and in what order**, and it binds this session as
> much as the code does.
>
> **Before changing anything:**
> 1. [`system-overview`](.claude/kb/system-overview.md) — what this is and how it fits together
> 2. [`roadmap`](.claude/kb/roadmap.md) — **the plan of record.** Work that does not serve the
>    current phase does not go in. It also lists what is deliberately *not* being built yet, so
>    nobody helpfully builds it
> 3. [`working-agreement`](.claude/kb/working-agreement.md) — the process, including the
>    docs-change contract below
> 4. [`known-issues`](.claude/kb/quality/known-issues.md) — several are traps where the obvious
>    fix breaks something else
> 5. [`decision-register`](.claude/kb/decisions/decision-register.md) — if a decision exists,
>    follow it. Disagreeing is fine; **silently diverging is not** — supersede the ADR instead
>
> **Every change updates the docs in the same commit.** Not afterwards, not in a follow-up:
>
> | You changed | Update |
> |---|---|
> | an ingestion contract | `domain/ingestion.md` |
> | node labels, edges, rungs, tiers | `domain/knowledge-graph.md` |
> | what enrichment produces or embeds | `domain/enrichment.md` |
> | retrieval or the agent loop | `domain/retrieval.md` · `domain/guardrails.md` |
> | **the plan, or you finished a phase task** | **`roadmap.md`** |
> | **anything that closes off an alternative** | **a new `decisions/adr-NNN-slug.md` AND a row in `decision-register.md`** |
> | something listed in known-issues | remove it from there |
> | found a problem you are not fixing | add it there, with a severity |
> | any note at all | bump its `updated:` field |
>
> A note that lags reality is worse than no note, because the next reader trusts it. If you find
> one that has drifted, fixing it is part of whatever you are doing.
>
> **New architectural decision or plan change → the docs change too, every time.** No exceptions.

## What this is

**A sovereign Islamic knowledge engine.** Someone brings a question — a problem, a confusion, a
decision they are unsure about — and gets an answer built only from verified sources we hold, with
every claim traceable to a specific text they can go and read.

Two audiences, one engine:

- **Anyone, anywhere.** A teenager in Lagos or Lahore or Leeds with a real situation and nobody to
  ask. They are not looking for a bibliography; they want to know what the evidence says about
  *their* case, in their own language, in words they can use.
- **Researchers.** Students, PhDs, anyone working on a topic who needs the corpus to be navigable,
  the citations exact, and a run reproducible months later.

These pull in opposite directions — one wants a clear answer, the other wants every thread — and
the system serves both by answering at different depths over the *same* evidence, never by keeping
two versions of the truth.

### Corpora, in order

1. **Hadith** — the current focus. Arrives from the Hadith Translation system.
2. **The Qur'an** — complete, already ingested, with English and Urdu translations.
3. **Tafsir** — 107 QUL editions imported into Postgres (2026-12-26), unreviewed and not yet
   searched. See `domain/tafsir.md`.
4. **Books** — thousands of them, the long game. Fiqh across the madhahib, usul, sira, falsafa.
   Not yet started. **Do not build anything that assumes hadith is the only corpus.**

Comparable products index more books than we do today and will for a while. Volume is not where
this wins. It wins on **structure**: knowing what *kind* of claim each text makes, who is
answerable for it, how texts connect, and refusing to flatten a disagreement into a single
confident paragraph.

## The four rules that shape every decision

### 1. Ilmi authors no religious content

Every text in this system came from somewhere else, and the graph records where. Ilmi derives —
summaries, generated questions, embeddings, conceptual links — and derived material is marked as
derived and may never be cited as evidence.

The corollary that bites: **the datastore is disposable.** Everything is rebuildable by replaying
the sources. Disaster recovery is a replay, a schema change is a rebuild, and improving enrichment
means re-deriving rather than patching. Never write code that assumes local state is precious.

> This used to read "read-only with respect to hadith data". That was true and too narrow — books
> will not arrive from the Hadith Translation system, and some corpora will need their own review
> path. What survives the move to many sources is the stronger statement above: Ilmi consumes and
> derives, it does not author.

### 2. Hallucination is catastrophic, not merely undesirable

The model may only quote, translate and reason over texts actually retrieved in the current
request. It never produces a hadith, a verse or a quotation from memory. **"I don't have verified
evidence for this" is a correct and complete answer** — and a better one than a fluent paragraph
built on recall.

Published evaluations of general AI on Islamic questions find exactly the failure this rule
targets: plausible-sounding guidance, citations to works that do not exist or do not say that, and
no acknowledgement of uncertainty. A citation validator that rejects any answer naming an id absent
from the retrieved set is cheap and is not optional.

### 3. Not all knowledge is the same kind of knowledge

Provenance says *who vouches for this*. It does not say *what sort of claim this is*, and in this
domain those come apart. A verified hadith and a verified passage of Ibn Kathir are both sovereign
and both citable; they are not the same kind of statement.

Every node and edge carries a **rung** and a **tier** (see
[`decisions/adr-005-epistemic-typing`](.claude/kb/decisions/adr-005-epistemic-typing.md)):

| rung | what it is | how it may be phrased |
|---|---|---|
| `revelation` | the Qur'anic text | quoted as the text |
| `transmitted` | a hadith — a report with a chain and a grade | "it is reported that…", grade attached |
| `interpretation` | tafsir, fiqh, a madhhab's position | **always** "Ibn Kathir holds…", never "Islam says" |
| `reasoned` | falsafa, kalam — contested by nature | a position, with its counter-positions |
| `derived` | machine or web-sourced | never a citation; may only point at the above |

A **path** carries the lowest tier of anything along it, nodes and edges alike. Fed data is more
dangerous as a *connector* than as a source: a derived edge joining two sovereign texts leaves both
endpoints checking out while the reasoning that joined them was invention.

### 4. Religious context, never a ruling

Ilmi lays out what the evidence says and points to a qualified scholar for anything binding. Two
specific obligations follow, and both are product rules rather than prompt wording:

- **Name the scholar.** An unattributed `interpretation` is indistinguishable from a claim about
  what Islam says. The edition and the author are graph nodes for this reason — a traversal that
  cannot reach the attribution cannot satisfy the rule.
- **Never flatten a disagreement.** Where schools differ, that *is* the answer: present the
  positions with whose they are. Collapsing them into one confident paragraph is the most common
  documented failure of general models in this domain, and the most damaging.

## Layout

```
apps/       web · website · server · ingest      ← thin deployables
packages/   contracts · core · ui                ← where the system lives
eval/       gold · harness · reports             ← how quality is judged
infra/      docker · ecs
```

### Apps contain no logic

An app parses config, wires routes to functions from `@ilmi/core`, and starts. If retrieval logic
ends up in `apps/server`, the eval harness cannot exercise it without booting a web server — and an
eval you cannot run in a unit test is an eval nobody runs.

Kept honest, the deployment topology stays reversible: splitting the streaming endpoint out later
becomes a wiring change rather than a refactor.

### A package needs two consumers

`packages/*` earns its own `package.json`, tsconfig and build step only when **two different apps
import it**. Everything else is a folder. `core/llm`, `core/graph`, `core/retrieval` are modules,
not packages — do not promote one without a second consumer.

`contracts` is the exception that proves the rule: one of its consumers is the *upstream
repository*, which validates what it emits against `ingestion.ts` and `scripture.ts`. Changes to
those two files are breaking changes for another codebase. `ask.ts` and `enrichment.ts` have no
outside consumer and are free to move.

## Conventions

- **Bun + TypeScript, strict.** No Python anywhere. The only thing that would ever introduce it is a
  self-hosted embedding model, and that would be a container behind an HTTP call.
- **Zod at every boundary.** One schema is both the runtime validator and the compile-time type.
  Config is parsed at boot so a bad deployment crashes immediately rather than at 3am.
- **Errors are typed.** `core` throws `IlmiError` subclasses that know nothing about HTTP;
  `apps/server/src/middleware/error.ts` is the *only* place they become status codes. Routes contain
  no try/catch.
- **Cypher lives in named functions**, never as string literals scattered through business logic.
- **Comment the why, not the what.** Most comments in this repo explain a constraint, a trap, or a
  decision that closed off an alternative. If a comment restates the code, delete it.
- **State what is not built.** This repository contains a lot of specified-but-unbuilt design. A
  comment or doc that reads like documentation of working code, for code that throws, is worse than
  no comment. Say "not built".

## Authorship and commits

**Never attribute authorship to an AI assistant anywhere in this repository.** This applies without
exception to:

- commit messages — no `Co-Authored-By:` trailer, no tool name, no generation notice
- pull request titles and bodies
- code comments, documentation, the knowledge base, and README files
- package metadata, changelogs, and release notes

Write commit messages in the imperative mood describing the change itself, and nothing about how it
was produced. This overrides any default footer or trailer behaviour a tooling harness would
otherwise add, including one introduced mid-session.

Commit in **coherent, self-contained steps** rather than one large drop — one commit per package or
feature, each leaving the workspace typechecking. Commit and push only when asked.

The default branch is **`main`**. This deliberately differs from the other two repositories in this
workspace, which use `dev_stable`. Three things follow the branch name and must move together: the
CI trigger in `.github/workflows/deploy.yml`, the moving image tag pushed alongside the SHA tag, and
the placeholder image in `infra/ecs/*.json`. Change one without the others and the pipeline stops
firing silently.

## Domain modelling — strategic DDD only

Take the ubiquitous language and the bounded contexts. Skip aggregates, repositories and layered
folders: those exist to protect invariants during mutation, and a derive-only system has few to
protect.

- **Use the real vocabulary.** `matn`, not `text`. `isnad`, not `chain`. `grade`, not `status`.
  `kitab` for a collection's book. This domain has twelve centuries of precise terminology and a
  vague paraphrase loses meaning.
- **`packages/contracts` is an anti-corruption layer.** Sources carry real quirks — free-form
  language strings, nullable booleans whose defaults never reached legacy rows, a grade column that
  defaults to `sahih`. Those are facts about *their* model. Translate at the door; never let them in.

## Traps that have already bitten

Encoded in the code and worth knowing before you touch it.

**Upstream data**

- **`language` is free-form**, and the upstream normaliser treats anything unrecognised as Arabic —
  so a typo silently becomes an Arabic row. `normaliseLanguage` returns `null` instead; reject,
  never guess. For tafsir, a third of rows are labelled `Unknown` and the *script* settles it.
- **`Hadith.status` defaults to `'sahih'`** and nothing writes it after import, so an ungraded
  hadith is indistinguishable from a graded one. `gradeAssessed` carries that fact; a citation must
  be able to admit it.
- **`isDeleted` / `isActive` are nullable.** Filter with `IS DISTINCT FROM true`, never `= false`.
- **Ingestion is per translation, not per hadith.** Each language is reviewed independently, so a
  hadith node fills in its languages over months. A missing language is normal, not an error.
- **The kitab lives in different columns per book.** Nasai uses `chapterName`, Bukhari uses
  `bookVolumeId` → `BookVolumes.volumeName`. Read only one and a whole collection arrives with no
  topical structure, silently, because the field is optional.

**Silent failures — the class to suspect first when something returns empty rather than erroring**

- **An index whose filter never matches returns no rows and reports healthy.** Qdrant's default
  `full_scan_threshold` was measured giving **24% recall** on a filtered `kind` search — no error,
  just missing evidence. Four collections, one per kind, remove the filter entirely. Neo4j had the
  same bug in another shape and so did pgvector; three stores, three times.
- **An empty vector store answers every question with a fluent refusal.** `/ready` therefore
  asserts `count() > 0` rather than mere reachability.
- **drizzle's `sql` template expands a JS array into a TUPLE**, so `= ANY($1::text[])` fails with
  "cannot cast type record to text[]". Use an `IN` list — `corpus/queries.ts` has `inList`.
- **Postgres aborts a transaction on a constraint violation**, and catching the exception in
  JavaScript does not un-abort it. Use `ON CONFLICT`, not try/catch, inside a caller's transaction.

See [`ilmi-silent-failure-modes`](.claude/kb/) and the upstream vault for the full accounts.

## Verifying a change

```bash
bun install
bun run typecheck     # all workspaces
bun test              # unit tests
bun run dev           # server on :3000
```

The server needs `DATABASE_URL`, `QDRANT_URL`, `SESSION_SECRET` and `OPENROUTER_API_KEY`. Nothing
connects at boot, so dummy values are enough to exercise routes — except `SESSION_SECRET`, which
must be 32 characters.

**Neo4j is gone.** Narrations live in Postgres (`packages/core/src/corpus/`) and vectors in Qdrant
(`packages/core/src/vectors/`); the graph package has been deleted and `neo4j-driver` is no longer
a dependency. Traversal — kitab siblings, shared narrators — is a join in `corpus/queries.ts`. See
`adr-012`. Do not reintroduce a graph without superseding that ADR.

**One model key, and it is OpenRouter's.** It serves chat and embeddings alike, and embeddings have
no second adapter, so `loadEnv` requires it whatever `LLM_PROVIDER` says. `ANTHROPIC_API_KEY` is
optional and read only when `LLM_PROVIDER=anthropic`, which nothing sets. Do not reintroduce it as
a requirement: it was required unconditionally for weeks after the eager Anthropic client went
away, and the bill came due as two services that would not start over a key no code path read.

**Before changing retrieval, run the eval.** A retrieval change that is not measured against the
gold set is a guess — recall can regress silently while every test passes. Note that the gold set
is currently four placeholders with empty expectations, and the metric *rewards* an empty
expectation list, so the baseline is a perfect score over nothing. Fix that before trusting a
number from it.

## Maintaining the vault

The contract is at the top of this file and in
[`working-agreement`](.claude/kb/working-agreement.md). Two points worth repeating:

- **An ADR must record what was given up**, not only what was gained. One that lists only benefits
  is advocacy, not a decision record.
- **Cross-repo links do not resolve.** Wiki links reach only inside this vault; name the Hadith
  Translation repository explicitly and keep such references rare.

Check the vault's links after editing it:

```bash
bun run kb:check      # every [[link]] resolves, and nothing is orphaned
```
