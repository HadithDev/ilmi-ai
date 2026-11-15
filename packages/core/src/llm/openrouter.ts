/**
 * OpenRouter chat, behind the same `LlmClient` interface as the direct path.
 *
 * ┌─ Why this exists ──────────────────────────────────────────────────────┐
 * │ `models.ts` pinned Anthropic model ids and `client.ts` talks to the    │
 * │ Anthropic SDK, so the whole system required an `ANTHROPIC_API_KEY`     │
 * │ that nothing had. The key actually available is OpenRouter's, which    │
 * │ serves chat AND embeddings — one key, one bill, one provider to swap.  │
 * │                                                                       │
 * │ The upstream repository already solved this exact problem in           │
 * │ `helpers/llm-adapters/` with an `LLM_PROVIDER` switch. Same shape here │
 * │ rather than a second invention.                                       │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Prices read live from OpenRouter on 2026-11-15, per million tokens in/out:
 * haiku-4.5 1.00/5.00 (`:batch` halves it) · opus-5.5 4.00/20.00 ·
 * opus-5 5.00/25.00. Note opus-5.5 is both newer and cheaper than the
 * originally pinned opus-5, which is why the mapping below prefers it.
 */

import { UpstreamError } from "../errors.ts";
import { JOB_CONFIG, MODELS, type Effort, type Job, type ModelId } from "./models.ts";
import type { LlmClient, LlmRequest } from "./client.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

/**
 * Logical model → OpenRouter's id.
 *
 * A map rather than string munging: OpenRouter's ids are `vendor/model` with
 * their own punctuation (`claude-haiku-4.5`, not `claude-haiku-4-5`), and a
 * generated id that does not exist is a 400 at the first real call rather than
 * a compile error.
 */
const OPENROUTER_IDS: Record<ModelId, string> = {
  // Opus 5.5 is newer and cheaper than the pinned Opus 5 — $4/$20 against
  // $5/$25. There is no reason to route generation at the older price.
  [MODELS.OPUS_5]: "anthropic/claude-opus-5.5",
  [MODELS.HAIKU_4_5]: "anthropic/claude-haiku-4.5",
};

/** Jobs with no latency requirement, where the batch tier halves the price. */
const BATCHABLE: ReadonlySet<Job> = new Set<Job>(["enrichment"]);

interface ChatResponse {
  choices?: { message?: { content?: string }; delta?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string };
}

export interface OpenRouterChatConfig {
  apiKey: string;
  /** Sent as `HTTP-Referer`/`X-Title`; OpenRouter uses them for attribution. */
  appUrl?: string;
  appName?: string;
  fetchImpl?: typeof fetch;
}

export function createOpenRouterLlmClient(config: OpenRouterChatConfig): LlmClient {
  const doFetch = config.fetchImpl ?? fetch;
  if (!config.apiKey) {
    throw new UpstreamError("OPENROUTER_API_KEY is required", "openrouter");
  }

  function modelFor(job: Job): string {
    const id = OPENROUTER_IDS[JOB_CONFIG[job].model];
    // `:batch` trades latency for half price. Only on jobs nobody waits for —
    // enrichment is hundreds of thousands of offline calls, and the whole
    // corpus pass is the single largest model cost in the system.
    return BATCHABLE.has(job) ? `${id}:batch` : id;
  }

  /**
   * Build an OpenAI-shaped body.
   *
   * The system prompt goes in the first message rather than a top-level field,
   * and that placement is load-bearing for cost: OpenRouter's caching is
   * prefix-matched, so the guardrails must come first and must not vary. Any
   * volatile content here silently invalidates the cache — nothing breaks, it
   * just costs more.
   */
  function body(req: LlmRequest, stream: boolean) {
    const config_ = JOB_CONFIG[req.job];
    const effort: Effort | undefined = req.effort ?? config_.effort;

    return {
      model: modelFor(req.job),
      max_tokens: config_.maxTokens,
      stream,
      messages: [
        { role: "system", content: req.system },
        ...req.messages.map((m) => ({
          role: m.role,
          content:
            typeof m.content === "string"
              ? m.content
              : // Anthropic allows a content-block array; flatten the text
                // blocks, which is all this system ever sends.
                m.content
                  .map((b) => ("text" in b ? b.text : ""))
                  .filter(Boolean)
                  .join("\n"),
        })),
      ],
      // Only sent when the job asks for it. OpenRouter forwards it to vendors
      // that understand it and ignores it elsewhere, so an unsupported value
      // is not a 400 the way it is against the vendor directly.
      ...(effort ? { reasoning: { effort } } : {}),
    };
  }

  function headers() {
    return {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      ...(config.appUrl ? { "HTTP-Referer": config.appUrl } : {}),
      ...(config.appName ? { "X-Title": config.appName } : {}),
    };
  }

  return {
    async complete(req) {
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify(body(req, false)),
        });
      } catch (cause) {
        throw new UpstreamError("Model request failed", "openrouter", { cause });
      }

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new UpstreamError(
          `Model request rejected: HTTP ${response.status} ${detail.slice(0, 300)}`,
          "openrouter",
        );
      }

      const payload = (await response.json()) as ChatResponse;
      if (payload.error) {
        throw new UpstreamError(`Model error: ${payload.error.message}`, "openrouter");
      }
      const text = payload.choices?.[0]?.message?.content;
      if (typeof text !== "string") {
        throw new UpstreamError("Model returned no text content", "openrouter");
      }
      return text;
    },

    stream(req) {
      // Returned as an async generator rather than assembled eagerly: the
      // whole point of streaming here is that source cards and prose reach the
      // reader while the answer is still being written.
      return (async function* () {
        let response: Response;
        try {
          response = await doFetch(ENDPOINT, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify(body(req, true)),
          });
        } catch (cause) {
          throw new UpstreamError("Model stream failed", "openrouter", { cause });
        }

        if (!response.ok || !response.body) {
          const detail = await response.text().catch(() => "");
          throw new UpstreamError(
            `Model stream rejected: HTTP ${response.status} ${detail.slice(0, 300)}`,
            "openrouter",
          );
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          // SSE frames are newline-delimited, and a chunk boundary can land
          // mid-frame — so keep the tail in the buffer rather than parsing it.
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (data === "[DONE]") return;
            try {
              const frame = JSON.parse(data) as ChatResponse;
              const delta = frame.choices?.[0]?.delta?.content;
              if (delta) yield delta;
            } catch {
              // OpenRouter emits comment frames as keep-alives. Skipping an
              // unparseable frame is correct; failing the stream is not.
            }
          }
        }
      })();
    },
  };
}
