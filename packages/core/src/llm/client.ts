/**
 * The model client.
 *
 * A thin wrapper over the Anthropic SDK that owns three things every call
 * needs and no call site should repeat: job-based model routing, per-model
 * capability handling, and cache-friendly prompt ordering.
 */

import Anthropic from "@anthropic-ai/sdk";
import { UpstreamError } from "../errors.ts";
import { JOB_CONFIG, MODEL_CAPABILITIES, capFor, type Effort, type Job } from "./models.ts";
import type { TokenUsage } from "./usage.ts";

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
  messages: Anthropic.MessageParam[];
  /**
   * Overrides the job default. Ignored for models that reject the parameter.
   * `null` turns reasoning off for this request: a concise answer over five
   * narrations gains little from thinking, and thinking is most of its wait.
   */
  effort?: Effort | null;
  /** Lower than the job's cap, never higher. See `JOB_CONFIG.generation`. */
  maxTokens?: number;
  /**
   * Ignore any per-job model override and use the Claude default. Used to
   * rewrite an answer whose quotations did not check out — see
   * `unverifiedQuotes` in agent.ts. A client with no overrides ignores it.
   */
  preferDefault?: boolean;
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
   * Called once with what this request cost, if the provider reported it.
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
  onUsage?: (usage: TokenUsage) => void;
  /**
   * Called with the model id that actually served the request — after any
   * fallback, so a reader of the work trail sees "Claude" when the open model
   * failed rather than the model that was configured. Fires once the model
   * has accepted the request (on a stream, before the first token).
   */
  onModel?: (model: string) => void;
}

export interface LlmClient {
  complete(req: LlmRequest): Promise<string>;
  stream(req: LlmRequest): AsyncIterable<string>;
}

export function createLlmClient(apiKey: string): LlmClient {
  const anthropic = new Anthropic({ apiKey });

  /**
   * Build request params for a job, including only fields the target model
   * accepts. Haiku 4.5 rejects `thinking` and `output_config.effort`; Opus 5
   * expects both.
   */
  function buildParams(req: LlmRequest): Anthropic.MessageCreateParams {
    const config = JOB_CONFIG[req.job];
    const caps = MODEL_CAPABILITIES[config.model];

    const params: Anthropic.MessageCreateParams = {
      model: config.model,
      max_tokens: capFor(req),
      // `cache_control` on the system block marks the cacheable prefix. Verify
      // it is working via `usage.cache_read_input_tokens` — a silent miss just
      // costs money, it does not fail.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: req.messages,
    };

    if (caps.adaptiveThinking && req.effort !== null) {
      params.thinking = { type: "adaptive" };
    }

    const effort = req.effort === null ? undefined : (req.effort ?? config.effort);
    if (caps.effort && effort) {
      params.output_config = { effort };
    }

    return params;
  }

  return {
    async complete(req) {
      try {
        const message = await anthropic.messages.create({
          ...buildParams(req),
          stream: false,
        });
        req.onModel?.(message.model);
        req.onUsage?.({
          // Cache reads are input tokens the user caused and we were billed
          // for, at a discount. Counting them keeps the number comparable
          // across a cache hit and a miss, which is what a daily allowance
          // needs if it is not to be twice as generous on a cold prompt.
          inputTokens:
            (message.usage?.input_tokens ?? 0) +
            (message.usage?.cache_read_input_tokens ?? 0) +
            (message.usage?.cache_creation_input_tokens ?? 0),
          outputTokens: message.usage?.output_tokens ?? 0,
        });
        return message.content
          .filter((block): block is Anthropic.TextBlock => block.type === "text")
          .map((block) => block.text)
          .join("");
      } catch (cause) {
        throw new UpstreamError("Model request failed", "anthropic", { cause });
      }
    },

    async *stream(req) {
      try {
        const stream = anthropic.messages.stream(buildParams(req));
        // Input usage arrives on `message_start` and output on `message_delta`,
        // so both have to be collected and reported once at the end rather
        // than from whichever event is seen first.
        let inputTokens = 0;
        let outputTokens = 0;
        for await (const event of stream) {
          if (event.type === "message_start") {
            req.onModel?.(event.message.model);
            const usage = event.message.usage;
            inputTokens =
              (usage?.input_tokens ?? 0) +
              (usage?.cache_read_input_tokens ?? 0) +
              (usage?.cache_creation_input_tokens ?? 0);
          }
          if (event.type === "message_delta") {
            outputTokens = event.usage?.output_tokens ?? outputTokens;
          }
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield event.delta.text;
          }
        }
        // After the loop, so an aborted stream reports nothing rather than a
        // partial figure that would be charged as if it were the whole answer.
        req.onUsage?.({ inputTokens, outputTokens });
      } catch (cause) {
        throw new UpstreamError("Model stream failed", "anthropic", { cause });
      }
    },
  };
}
