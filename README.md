# Ilmi AI

A multilingual question-answering platform built on verified ahadith. Ask a question in Arabic,
Urdu or English and get an answer assembled **only** from authenticated narrations, with every
claim tied to a named source and its grading.

---

## Status: scaffolding complete, not yet functional

The repository builds, typechecks, tests and deploys. **It cannot answer a question yet.**
`POST /v1/ask` returns `501` by design.

| Area | State |
|---|---|
| Monorepo, build, CI pipeline | Working |
| Contracts, error model, config | Working |
| HTTP server, routes, channels | Working — `/health`, validation, error mapping, graceful shutdown |
| Ingest worker, idempotent graph writes | Written, not yet run against a live Neo4j |
| Database schema and migrations | Written and generated, never applied |
| Design system, chat UI, public site | Working — rendering **fixture data** |
| **Retrieval** | **Not built.** Ports defined, implementation pending |
| **Answering agent** | **Not built.** Wired, throws `NotImplemented` |
| **Enrichment pipeline** | **Not built** |
| **Gold evaluation set** | **4 placeholder entries, English only, no expected ahadith** |
| Frontend ↔ API wiring | Not connected — no `fetch` call exists in either app |
| Embedding / reranker model | Not chosen |
| Neo4j, Redis, AWS resources | Not provisioned |

The stubs are deliberate, not oversights. Retrieval determines answer quality, and building it
before there is a gold set to measure against produces sophistication nobody can justify. The ports
are defined so the eval harness can measure each implementation without changing.

**The nearest milestone is Phase 0**, which is not a coding task: 50–100 real questions paired with
the ahadith that should answer them, identified by someone qualified.

---

## The idea

Hadith scholarship solved a version of this problem twelve centuries ago. A narration is not
accepted because it sounds right; it is accepted because its chain of transmission is known, named
and graded. The *isnad* is provenance metadata.

Ilmi applies the same discipline to machine-generated answers. Every node in the knowledge graph,
every relationship between narrations, and every sentence in an answer carries a chain: who asserted
it, on what evidence, and whether a human signed it off. An assertion without a chain does not enter
the knowledge base and does not reach a user.

Two consequences shape every technical decision:

**This system is read-only with respect to hadith data.** It consumes verified ahadith from the
Hadith Translation system and derives everything else. All scholarly review — including juristic
relationships between narrations — happens upstream. There is no human write path here.

**The datastore is therefore disposable.** Everything can be rebuilt by replaying the upstream feed.
Disaster recovery is a replay, a schema change is a rebuild, and improving enrichment means
re-deriving rather than patching. Nothing of value exists only in this system.

---

## Why retrieval is the hard part

Consider a real question:

> *"I ate something by mistake while fasting — did my fast break?"*

The narration that resolves it reads *"Whoever forgets and eats or drinks, let him complete his
fast, for Allah has fed him."* The two share almost no vocabulary. Keyword search misses it, and
vector similarity ranks it below the generic "what invalidates a fast" narrations — which, returned
alone, produce a confidently wrong answer.

Three mechanisms close that gap:

1. **Enrichment at ingestion.** Each hadith is read once, offline, and annotated with the questions
   it answers and the real-life situations it addresses. Those generated phrasings are embedded
   separately, so a person's wording has something close to match against.
2. **Multiple vectors per hadith** — the narration text, each generated question, each scenario, and
   a summary — all resolving to the same node, so any angle of approach finds it.
3. **Graph traversal.** Search finds an entry point; edges deliver the rest. Reaching the
   forgetfulness exception from the general nullifiers requires following a `QUALIFIES` relationship
   that no similarity measure can see.

Juristic relationships (`ABROGATES`, `QUALIFIES`, `APPARENT_CONFLICT`) are **never derived here**.
They arrive across the ingestion contract only after a scholar has signed them, carrying that
reviewer's identity — so an unreviewed abrogation claim cannot shape an answer, because it does not
exist here to traverse.

---

## Architecture

```
┌─ Hadith Translation (upstream, separate repo) ──────────────────┐
│  verification pipeline · AI checking · human sign-off           │
│  scholar console: fiqh ontology, juristic relationships         │
└──────────────────────────┬──────────────────────────────────────┘
                           │  translation.signed_off  (sahih only)
                           │  relation.signed_off
                           ▼           one-way; the right side is rebuildable
┌─ Ilmi AI ───────────────────────────────────────────────────────┐
│  ingest ──enrich──► Neo4j (graph + vector indexes)              │
│                        ▲                                        │
│  server  ──retrieve────┘   ──► answer + citations + traversal   │
│    │                                                             │
│    ├─ web      chat UI (SPA)                                    │
│    ├─ website  public site (prerendered)                        │
│    └─ channels telegram · whatsapp · external API               │
└──────────────────────────────────────────────────────────────────┘
```

**Stack:** Bun + Hono, TypeScript throughout (no Python), Neo4j for graph and vectors, Postgres for
conversations, Redis + BullMQ for ingestion, React + Vite for both frontends.

---

## Layout

```
apps/
  web/        chat UI — Vite + React, client-rendered
  website/    public site — prerendered to static HTML at build time
  server/     Bun + Hono: REST, /ask streaming, channel adapters
  ingest/     BullMQ worker: feed → enrich → project graph
packages/
  contracts/  Zod schemas — every boundary, including the upstream one
  core/       all domain logic: llm · graph · retrieval · agent · db
  ui/         design system, shared by both frontends
eval/         gold set + scoring harness
infra/        Dockerfile, ECS task definitions, deployment checklist
.claude/kb/   knowledge base vault
```

Two rules keep this honest:

**Apps contain no logic.** An app parses config, wires routes to functions from `@ilmi/core`, and
starts. If retrieval logic lives in `apps/server`, the eval harness cannot exercise it without
booting a web server — and an eval you cannot run in a unit test is an eval nobody runs.

**A package needs two consumers.** `packages/*` earns its own manifest and build step only when two
apps import it. Everything else is a folder.

---

## Getting started

```bash
bun install
bun run typecheck
bun test
```

Run the server:

```bash
NEO4J_URI=bolt://localhost:7687 NEO4J_USER=neo4j NEO4J_PASSWORD=dev \
ANTHROPIC_API_KEY=sk-dev DATABASE_URL=postgres://localhost/ilmi \
bun run dev
```

Nothing connects at boot, so placeholder values are enough to exercise every route except `/ask`.

Frontends:

```bash
cd apps/web     && bunx vite    # :5173  chat UI
cd apps/website && bunx vite    # :5175  public site
```

Before trusting the runtime, verify the two dependencies that do socket-level work:

```bash
bun run smoke:infra
```

Bun's remaining compatibility gaps cluster in libraries like the Neo4j driver and BullMQ. Both are
load-bearing here, and finding a problem after the architecture depends on them is expensive. If
either fails, the same Hono code runs unchanged on Node.

---

## Guardrails

These are product rules, enforced in code and prompt, not preferences:

- **Never from memory.** The model may only use ahadith retrieved in the current request. If
  retrieval returns nothing relevant, the answer says so. That is a complete, correct response.
- **Every claim cited**, with reference and grading, always visible — never behind a disclosure.
- **Verified translations only.** Answers render in the user's language, but quoted hadith text uses
  human-signed-off translations. The model does not re-translate sacred text.
- **Context, never fatwa.** The system presents evidence and points to a qualified scholar for a
  binding ruling. It does not resolve scholarly disagreement by choosing a side.
- **Authentic narrations only**, filtered at ingestion *and* again at query time. The duplication is
  deliberate given what a leak would cost.

---

## Traps inherited from upstream

Encoded in `packages/contracts`, which acts as an anti-corruption layer:

- **`language` is a free-form string upstream**, and their normaliser treats anything unrecognised as
  Arabic — so a typo silently becomes an Arabic row. `normaliseLanguage` returns `null` instead.
- **`Hadith.status` is `ENUM('sahih','zaeef')` and defaults to `'sahih'`.** There is no `hasan`
  value. An ungraded hadith is indistinguishable from a graded one, so **the authenticity guarantee
  this whole system rests on needs auditing before it is trusted.** This is the single assumption
  most worth falsifying early.
- **`isDeleted` / `isActive` are nullable.** Filter with `IS DISTINCT FROM true`, never `= false`.
- **Ingestion is per translation, not per hadith.** Each language is signed off independently, so a
  hadith fills in its languages over months. A missing language is normal.

---

## Build order

Each phase ends at a gate that proves the next is worth starting.

| Phase | Work | Gate |
|---|---|---|
| **0** | Gold set, ingestion contract agreed, grading audit | A gold set exists and the grade is known to be real |
| 1 | Flat baseline: hybrid search + grade filter + rerank | A baseline number to beat |
| 2 | Enrichment, multi-vector indexing, query transformation | Measurable lift over Phase 1 |
| 3 | Neo4j graph, traversal in retrieval | Verified edges recover ahadith flat search missed |
| 4 | Answering agent, guardrails, streaming UI | Grounding rate 100% on the gold set |
| 5 | Reflection loop, all languages, Telegram, external API | Parity across channels |

The graph lands in Phase 3, not Phase 1 — not because it is optional, but because building it before
there is a baseline means never knowing what it bought.

---

## Deployment

Runs on the existing `hadith-cluster` in `us-east-2`: EC2 launch type, bridge networking, arm64.
One image, three roles selected by the `command` override in each task definition.

CI builds on push to `main`, runs migrations as a standalone task, then rolls the services. A failed
migration stops the deploy with the old code still serving the old schema.

**`infra/README.md` lists what must be done by hand before the first deploy.** Two items block
everything: `githubActionsDeployRole` does not yet trust this repository, and `ecsTaskExecutionRole`
needs access to the new secret.
