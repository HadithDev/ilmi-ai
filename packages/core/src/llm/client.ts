/**
 * The model client interface.
 *
 * One implementation, OpenRouter (`openrouter.ts`). There used to be a second,
 * direct to the Anthropic SDK, kept "in case the account ever exists"; it was
 * removed with every Claude model on 2026-12-26 (adr-027). The interface stays
 * so the eval harness and tests can stand in for the network.
 */

import type { Job, Effort } from "./models.ts";
import type { TokenUsage } from "./usage.ts";

/** A turn of the conversation. Text blocks are flattened before sending. */
export interface LlmMessage {
  role: "user" | "assistant";
  content: string | { type: "text"; text: string }[];
}

export interface LlmRequest {
  job: Job;
  /**
   * Stable across every request for a given job — guardrails, output rules,
   * the no-fatwa boundary. Placed first and cached.
   *
   * Prompt caching is prefix-matched, so anything volatile in here (a
   * timestamp, a request id) silently invalidates the whole cache and nothing
   * visibly breaks. Keep it frozen; put the variable parts in `messages`.
   */
  system: string;
  messages: LlmMessage[];
  /**
   * Overrides the job default. `null` turns reasoning off for this request, or
   * down to low for a model that cannot turn it off (`REASONING_MANDATORY`): a concise answer over five
   * narrations gains little from thinking, and thinking is most of its wait.
   */
  effort?: Effort | null;
  /** Lower than the job's cap, never higher. See `JOB_CONFIG.generation`. */
  maxTokens?: number;
  /**
   * Try the job's fallback model first, then its primary. Used to rewrite an
   * answer whose quotations did not check out (`unverifiedQuotes` in
   * agent.ts): asking the model that invented a quote to try again is the
   * least likely way to get one that does not.
   */
  useFallback?: boolean;
  /**
   * Force the response into a shape.
   *
   * Without this the model free-forms JSON and gets it partly right — which is
   * worse than getting it wrong, because a half-filled object validates for
   * the fields it did supply and fails only on the rest. Observed: three
   * enrichment calls, three different subsets of the schema missing.
   *
   * Derived from the zod schema rather than hand-written, so what we ask for
   * and what we accept cannot drift.
   */
  responseSchema?: { name: string; schema: Record<string, unknown> };
  /**
   * Called once with what this request cost, if the provider reported it, and
   * the model that really served it, which after a fallback is not the
   * configured one.
   *
   * A callback rather than a return value because `complete` and `stream` have
   * to report the same thing and a stream cannot carry it in what it yields
   * without every consumer destructuring deltas. It is also optional, so the
   * call sites that do not meter — enrichment, retrieval — are untouched.
   *
   * Not guaranteed to fire: a provider that omits usage, or a stream that
   * errors before its terminal frame, reports nothing. A caller that must not
   * undercount should treat silence as unknown, not as zero.
   */
  onUsage?: (usage: TokenUsage, served: { model: string; costUsd?: number | undefined }) => void;
  /**
   * Called with the model id that actually served the request — after any
   * fallback, so a reader of the work trail sees the fallback model when the
   * primary failed rather than the model that was configured. Fires once the model
   * has accepted the request (on a stream, before the first token).
   */
  onModel?: (model: string) => void;
}

export interface LlmClient {
  complete(req: LlmRequest): Promise<string>;
  stream(req: LlmRequest): AsyncIterable<string>;
}
