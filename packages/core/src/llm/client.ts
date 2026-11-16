/**
 * The model client.
 *
 * A thin wrapper over the Anthropic SDK that owns three things every call
 * needs and no call site should repeat: job-based model routing, per-model
 * capability handling, and cache-friendly prompt ordering.
 */

import Anthropic from "@anthropic-ai/sdk";
import { UpstreamError } from "../errors.ts";
import { JOB_CONFIG, MODEL_CAPABILITIES, type Effort, type Job } from "./models.ts";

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
  /** Overrides the job default. Ignored for models that reject the parameter. */
  effort?: Effort;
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
      max_tokens: config.maxTokens,
      // `cache_control` on the system block marks the cacheable prefix. Verify
      // it is working via `usage.cache_read_input_tokens` — a silent miss just
      // costs money, it does not fail.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: req.messages,
    };

    if (caps.adaptiveThinking) {
      params.thinking = { type: "adaptive" };
    }

    const effort = req.effort ?? config.effort;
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
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield event.delta.text;
          }
        }
      } catch (cause) {
        throw new UpstreamError("Model stream failed", "anthropic", { cause });
      }
    },
  };
}
