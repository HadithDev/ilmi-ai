/**
 * The embedding port.
 *
 * One interface so the model behind it can change without touching enrichment
 * or retrieval — and, more importantly, so a self-hosted deployment is a swap
 * rather than a rewrite. `bge-m3` is open-weight precisely so that stays true.
 *
 * ┌─ The invariant that matters more than the interface ───────────────────┐
 * │ NEVER MIX VECTORS FROM DIFFERENT MODELS IN ONE INDEX. Cosine distance  │
 * │ between two models' outputs is not small-and-meaningful, it is         │
 * │ meaningless — and nothing fails. Queries just return the wrong rows.   │
 * │                                                                       │
 * │ Hence `dimensions` and `model` on the port: the dimension is checked   │
 * │ against the graph's declared constant at construction, and the model   │
 * │ id is recorded on every vector so a later audit can tell what produced │
 * │ what. Upstream already holds 768-dimension verse vectors from an       │
 * │ unknown model; they are deliberately not imported for this reason.     │
 * └────────────────────────────────────────────────────────────────────────┘
 */

import type { Language } from "@ilmi/contracts";

/**
 * Whether this text is a question being asked or a document being stored.
 *
 * Retrieval is asymmetric: the thing someone types and the thing sitting in
 * the corpus play different roles, and several embedding models accept a hint
 * to that effect. `bge-m3` does not require instruction prefixes the way E5
 * does, but passing the hint costs nothing and makes the asymmetry explicit
 * rather than accidental.
 */
export type EmbeddingRole = "query" | "document";

export interface EmbedOptions {
  role: EmbeddingRole;
  /**
   * The language of the text, when known.
   *
   * Advisory. The whole point of a multilingual model is that one space holds
   * all three, so this is for logging and cost attribution rather than for
   * routing — a per-language model would mean three vector spaces and no
   * cross-lingual matching, which is the opposite of what this corpus needs.
   */
  language?: Language;
}

export interface EmbeddingProvider {
  /** Provider-qualified model id, recorded alongside every vector produced. */
  readonly model: string;
  /** Vector width. Must equal the graph's `VECTOR_DIMENSIONS`. */
  readonly dimensions: number;
  /** Largest batch this provider will accept in one request. */
  readonly maxBatch: number;

  /**
   * Embed a batch, returning vectors in the same order as the input.
   *
   * Order is part of the contract: callers pair the result with their own
   * array of `EmbeddingUnit`s by index, and a provider that reordered or
   * dropped a row would silently attach every vector to the wrong text. An
   * implementation must verify the count it got back rather than trusting it.
   */
  embed(texts: readonly string[], options: EmbedOptions): Promise<number[][]>;
}

/** Thrown when a provider returns something structurally unusable. */
export class EmbeddingError extends Error {
  constructor(
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "EmbeddingError";
  }
}
