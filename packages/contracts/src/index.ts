/**
 * @ilmi/contracts — the shape of every boundary in the system.
 *
 * Imported by the server, the ingest worker, both frontends, and (for the
 * ingestion schemas) by the upstream Hadith Translation system. That last
 * consumer is why this is a package rather than a folder inside core: a
 * contract with two hand-maintained copies always drifts, and the drift shows
 * up as silently missing data rather than an error anyone sees.
 */

export * from "./domain.ts";
export * from "./sources.ts";
export * from "./ingestion.ts";
export * from "./scripture.ts";
export * from "./enrichment.ts";
export * from "./ask.ts";
export * from "./library.ts";
