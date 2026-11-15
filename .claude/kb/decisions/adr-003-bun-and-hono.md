---
title: "ADR-003 — Bun and Hono, TypeScript everywhere, no Python"
updated: 2026-11-15
status: accepted
---

# ADR-003 — Bun and Hono, no Python

## Context

The obvious stack for a RAG system is Python — LangChain, LlamaIndex, the whole ML ecosystem. The
frontend is TypeScript regardless. The upstream system is Node/Express.

## Decision

**Bun + Hono for services, TypeScript throughout, no Python anywhere.** One language across
contracts, server, workers and both frontends.

## What this gave up

- **The Python RAG ecosystem.** Every orchestration framework, every evaluation library, every
  reference implementation is Python-first. We write more ourselves.
- **Team familiarity with Express.** Hono is close but not identical.
- **Bun's maturity.** Newer runtime, smaller ecosystem, occasional rough edges in tooling.
- **Local model hosting.** A self-hosted embedding model would have to be a container behind HTTP
  rather than an in-process library.

## What it bought

`packages/contracts` is one zod schema that is simultaneously the runtime validator, the
compile-time type, and the structured-output schema handed to the model. Across a language boundary
that becomes two definitions that drift — and the drift shows up as silently missing data rather
than an error anyone sees. That was judged to outweigh the ecosystem loss, because the hard part
here is correctness at boundaries, not model orchestration.

## Related
[[local-dev]] · [[working-agreement]]
