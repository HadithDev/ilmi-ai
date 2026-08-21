/**
 * Retriever construction.
 *
 * The implementation arrives in phases, and each phase is measured against the
 * gold set before the next is started:
 *
 *   Phase 1 — hybrid search (vector + full-text) + grade filter + rerank
 *   Phase 2 — multi-vector matching over generated questions and scenarios
 *   Phase 3 — graph traversal from the search entry point
 *
 * The interface does not change between them, so the eval harness written in
 * Phase 0 measures all three without modification. That is the point of
 * defining the port before any of the implementations exist.
 */

import { IlmiError } from "../errors.ts";
import type { GraphClient } from "../graph/index.ts";
import type { RetrievalQuery, RetrievalResult, Retriever } from "./types.ts";

export interface RetrieverDeps {
  graph: GraphClient;
  /** Turns query text into a vector. Chosen by measurement in Phase 1 —
   *  multilingual quality varies sharply across Arabic and Urdu, and vendor
   *  benchmarks do not predict it. */
  embed: (text: string, language: string) => Promise<number[]>;
}

class NotImplementedError extends IlmiError {
  readonly code = "not_implemented";
}

export function createRetriever(_deps: RetrieverDeps): Retriever {
  return {
    async retrieve(_query: RetrievalQuery): Promise<RetrievalResult> {
      throw new NotImplementedError(
        "Retrieval is not built yet. Phase 0 (the gold set) comes first, so that " +
          "Phase 1's baseline has something to be measured against.",
      );
    },
  };
}
