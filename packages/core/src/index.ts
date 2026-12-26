/**
 * @ilmi/core — everything the system knows how to do.
 *
 * Imported by `apps/server` and `apps/ingest`, which are thin shells around
 * it. The rule that keeps this honest: an app parses config, wires routes to
 * functions from here, and starts. If logic lives in an app instead, the eval
 * harness cannot exercise it without booting a web server — and an eval you
 * cannot run in a unit test is an eval nobody runs.
 */

export * from "./errors.ts";
export * from "./auth/index.ts";
export * from "./db/index.ts";
export * from "./conversations/index.ts";
export * from "./embeddings/index.ts";
export * from "./enrichment/index.ts";
export * from "./llm/index.ts";
export * from "./retrieval/index.ts";
export * from "./agent/index.ts";
export * from "./vectors/index.ts";
export * from "./rerank/index.ts";
export * from "./corpus/index.ts";
export * from "./questions/index.ts";
export * from "./tafsir/index.ts";
