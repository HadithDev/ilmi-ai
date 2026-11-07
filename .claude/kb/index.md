---
title: Knowledge base index
updated: 2026-11-08
---

# Ilmi AI — knowledge base

Map of content for this repository. Notes are small and cross-linked on purpose: read the one you
need, follow links outward, don't load the whole vault.

**If you only read one file, read [[system-overview]].**

> **Status:** this vault is being written alongside the code. Entries marked *(to write)* are
> planned notes, not missing ones — the design they describe is settled and lives in the system plan
> until it lands here. Do not treat an unwritten note as an undecided question.

## Orientation
- [[system-overview]] — what this is and how the pieces fit *(to write)*
- [[glossary]] — hadith vocabulary and system terms *(to write)*

## Domain
- [[knowledge-graph]] — nodes, edges, trust tiers, provenance *(to write)*
- [[ingestion]] — the four corpora, the publishable predicate, what is outstanding
- [[ingestion-contract]] — what crosses the boundary, and when *(to write)*
- [[enrichment]] — extraction and linking stages *(to write)*
- [[retrieval]] — hybrid search, traversal, the agent loop *(to write)*
- [[answer-modes]] — cite · explain · context *(to write)*
- [[guardrails]] — grounding, citation, the no-fatwa boundary *(to write)*

## Architecture
- [[monorepo-layout]] — apps, packages, the rule for adding one *(to write)*
- [[services]] — server, ingest, how they deploy *(to write)*
- [[data-stores]] — Neo4j, Postgres, Redis — what lives where *(to write)*
- [[model-routing]] — which model does which job, and why *(to write)*

## Delivery
- [[local-dev]] — bun install → running locally *(to write)*
- [[cicd-pipeline]] *(to write)*
- [[runbooks]] — rebuild the graph · replay the feed · roll back *(to write)*

## Quality
- [[evaluation]] — the gold set, the metrics, how to run it *(to write)*
- [[known-issues]] — open problems, with severity *(to write)*

## Security
- [[secrets-and-credentials]] *(to write)*

## Decisions
Four ADRs are already implied by choices made during planning. Each closed off a real alternative,
and the reasoning — including what was given up — should be written down before it is forgotten:

- [[adr-001-read-only-consumer]] — gave up local curation and the scholar console *(to write)*
- [[adr-002-neo4j-over-relational-graph]] — gave up reusing the existing Postgres *(to write)*
- [[adr-003-bun-and-hono]] — gave up team familiarity with Express/Node *(to write)*
- [[adr-004-spa-over-ssr]] — gave up organic search on the chat app *(to write)*
- [[adr-005-epistemic-typing]] — gave up a single trust axis, and in-place promotion of fed data

## Related
The upstream system has its own vault covering the corpus, the verification pipeline and the shared
AWS account. It lives in the `hadith_translation_backend` repository at `.claude/kb/` — reference it
by name, since `[[links]]` do not resolve across repositories.
