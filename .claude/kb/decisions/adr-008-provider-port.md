---
title: "ADR-008 — One provider port for chat and embeddings"
updated: 2026-12-26
status: accepted — implemented 2026-11-15 · Anthropic path removed by ADR-027
---

# ADR-008 — One provider port

## Context

`packages/core/src/llm/models.ts` pins Anthropic model ids (`claude-opus-5`, `claude-haiku-4-5`)
and config requires `ANTHROPIC_API_KEY` at boot — which the ingest worker demands and never uses.

The intended provider is **OpenRouter**, which serves chat and embeddings on one key. **Nothing in
Ilmi reads `OPENROUTER_API_KEY`** — zero references. And no embedding model is named anywhere;
`RetrieverDeps.embed` is a bare function field whose only implementation throws.

## Decision

A **provider port** with an `LLM_PROVIDER` switch, covering both chat and embeddings, and an
`EmbeddingProvider` interface exposing `embed(texts, language)` and `dimensions`.

The upstream repository already has this exact pattern in `helpers/llm-adapters/` with a
`LLM_PROVIDER` env var. **Copy it rather than reinventing it.**

## What this gives up

- **Directness.** One more indirection between a call site and the model.
- **Provider-specific features.** Anything only one provider exposes has to be either abstracted or
  foregone. Prompt caching and batch endpoints differ in shape between them.
- **A single known-good path.** Two providers means two configurations that can each be wrong.

## What it buys

Sovereignty that is real rather than aspirational: `bge-m3` is open-weight, so a self-hosted
deployment behind the same port keeps every stored vector valid. Swapping the chat provider becomes
a config change rather than a refactor.

**Hard constraint:** never mix vectors from different models in one index. Cosine distance between
them is meaningless. `dimensions` is on the port so a mismatch fails at construction rather than at
query time.

## Related
[[enrichment]] · [[roadmap]]
