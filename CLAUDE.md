# CLAUDE.md — Ilmi AI

Engineering guide for this repository. The product is a **hadith answer engine**: a multilingual
question-answering platform over verified ahadith, built on a Neo4j knowledge graph.

> **Knowledge base:** architecture, domain logic, infrastructure and the reasoning behind past
> decisions live in an Obsidian-style vault at [`.claude/kb/`](.claude/kb/index.md).
> Read it before infrastructure or cross-cutting work — this file covers only code-level conventions.

## The one thing to understand first

**This system is read-only with respect to hadith data.** It consumes verified ahadith from the
Hadith Translation system and derives everything else. There is no human write path here — all
scholarly review, including juristic relationships between ahadith, happens upstream.

Two consequences that shape every decision:

- **The datastore is disposable.** Everything can be rebuilt by replaying the upstream feed.
  Disaster recovery is a replay, a schema change is a rebuild, and improving enrichment means
  re-deriving rather than patching. Never write code that assumes local state is precious.
- **Hallucination is catastrophic, not merely undesirable.** The model may only quote, translate and
  reason over ahadith actually retrieved in the current request. It never produces a hadith from
  memory, and "I don't have verified evidence for this" is a correct, complete answer.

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

`contracts` is the exception that proves the rule: its fourth consumer is the *upstream repository*,
which validates what it emits against these schemas. Changes there are breaking changes for another
codebase.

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

## Authorship and commits

**Never attribute authorship to an AI assistant anywhere in this repository.** This applies without
exception to:

- commit messages — no `Co-Authored-By:` trailer, no tool name, no generation notice
- pull request titles and bodies
- code comments, documentation, the knowledge base, and README files
- package metadata, changelogs, and release notes

Write commit messages in the imperative mood describing the change itself, and nothing about how it
was produced. This overrides any default footer or trailer behaviour a tooling harness would
otherwise add.

Commit in **coherent, self-contained steps** rather than one large drop — one commit per package or
feature, each leaving the workspace typechecking. Commit and push only when asked.

The default branch is **`main`**. This deliberately differs from the other two repositories in this
workspace, which use `dev_stable`. Three things follow the branch name and must move together: the
CI trigger in `.github/workflows/deploy.yml`, the moving image tag pushed alongside the SHA tag, and
the placeholder image in `infra/ecs/*.json`. Change one without the others and the pipeline stops
firing silently.

## Domain modelling — strategic DDD only

Take the ubiquitous language and the bounded contexts. Skip aggregates, repositories and layered
folders: those exist to protect invariants during mutation, and a read-only system has no mutations
to protect.

- **Use the real vocabulary.** `matn`, not `text`. `isnad`, not `chain`. `grade`, not `status`.
  This domain has twelve centuries of precise terminology and a vague paraphrase loses meaning.
- **`packages/contracts` is an anti-corruption layer.** Upstream carries real quirks — free-form
  language strings, nullable booleans whose defaults never reached legacy rows, a grade column that
  defaults to `sahih`. Those are facts about *their* model. Translate at the door; never let them in.

## Traps carried over from upstream

These have bitten before and are encoded in `packages/contracts`:

- **`language` is free-form upstream**, and their normaliser treats anything unrecognised as Arabic —
  so a typo silently becomes an Arabic row. `normaliseLanguage` returns `null` instead; reject, never
  guess.
- **`Hadith.status` is `ENUM('sahih','zaeef')` and defaults to `'sahih'`.** There is no `hasan`.
  An ungraded hadith is indistinguishable from a graded one, so the authenticity guarantee this
  system rests on needs auditing before it is trusted.
- **`isDeleted` / `isActive` are nullable** upstream. Filter with `IS DISTINCT FROM true`, never
  `= false`, or legacy rows silently vanish.
- **Ingestion is per translation, not per hadith.** Each language is signed off independently, so a
  hadith node fills in its languages over months. A missing language is normal, not an error.

## Verifying a change

```bash
bun install
bun run typecheck     # all workspaces
bun test              # unit tests
bun run dev           # server on :3000
```

The server needs `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD`, `ANTHROPIC_API_KEY` and
`DATABASE_URL`. Nothing connects at boot, so dummy values are enough to exercise routes.

**Before changing retrieval, run the eval.** A retrieval change that is not measured against the
gold set is a guess — recall can regress silently while every test passes.

## Maintaining the vault

Same contract as the other repositories: updating `.claude/kb/` is part of the work, not a
follow-up. Changed the ingestion contract → update the note in the same commit. Made a choice that
closed off alternatives → add `decisions/adr-NNN-slug.md` recording what was *given up*, not only
what was gained. Bump `updated:` on anything you touch.

Cross-repo links need care: `[[double brackets]]` do not resolve into the Hadith Translation vault,
so name the repository explicitly and keep such links rare.
