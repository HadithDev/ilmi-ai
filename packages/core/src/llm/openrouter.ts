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
import { JOB_CONFIG, MODELS, capFor, type Effort, type Job, type ModelId } from "./models.ts";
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

/** The Claude model a job uses when no override is set. */
export function defaultOpenRouterModel(job: Job): string {
  return OPENROUTER_IDS[JOB_CONFIG[job].model];
}

/**
 * Jobs that could use the batch tier — currently none, and that is a finding
 * rather than an omission.
 *
 * `:batch` halves the price and enrichment has no latency requirement, so it
 * looked like free money. It is not reachable this way: OpenRouter refuses it
 * outright with "anthropic/claude-haiku-4.5:batch cannot be used with the
 * chat/completions endpoint". The batch tier is a SEPARATE asynchronous API
 * with its own submit-and-poll shape, not a model-id suffix.
 *
 * Worth revisiting for a corpus-wide pass, where halving the largest model
 * cost in the system is worth building a second code path for. Not worth it
 * for a run of fifty.
 */
const BATCHABLE: ReadonlySet<Job> = new Set<Job>();

interface ChatResponse {
  choices?: { message?: { content?: string }; delta?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string };
}

export interface OpenRouterChatConfig {
  apiKey: string;
  /**
   * Any OpenRouter model id per job, replacing the Claude default for that
   * job — the operator chose open models for writing and deciding on
   * 2026-12-12 (adr-018). Set from `MODEL_<JOB>` env vars.
   *
   * An override that fails is retried once on the job's Claude default and
   * logged. A mistyped id is a 400 on every call, and an answer that silently
   * comes from the default is far better than no answer while someone finds
   * the typo in the logs. A 402 (out of credit) is not retried: the default
   * would be refused for the same reason.
   */
  models?: Partial<Record<Job, string>>;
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

  const overrides = config.models ?? {};

  function defaultModelFor(job: Job): string {
    return OPENROUTER_IDS[JOB_CONFIG[job].model];
  }

  function modelFor(job: Job): string {
    const id = overrides[job] ?? OPENROUTER_IDS[JOB_CONFIG[job].model];
    // Empty today — see BATCHABLE above. Kept as a seam so adding the real
    // batch API later is a change in one place.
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
  function body(req: LlmRequest, stream: boolean, model: string) {
    const config_ = JOB_CONFIG[req.job];
    const effort: Effort | undefined = req.effort === null ? undefined : (req.effort ?? config_.effort);
    const isOverride = model !== defaultModelFor(req.job);

    return {
      model,
      max_tokens: capFor(req),
      stream,
      // Without this the streamed response carries no usage at all and a
      // streamed answer would cost a user nothing against their allowance,
      // which is every answer they actually read.
      ...(stream ? { stream_options: { include_usage: true } } : {}),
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
      // `null` is an explicit "do not think". For Claude, omitting the field
      // already means no thinking. For the open hybrid models (DeepSeek V4,
      // Qwen) omitting it means their default, which is to reason — spending
      // a concise answer's token cap and most of its wait before the first
      // visible word — so an override is told outright.
      ...(effort
        ? { reasoning: { effort } }
        : req.effort === null && isOverride
          ? { reasoning: { enabled: false } }
          : {}),
      // Structured output is supported per ENDPOINT, not per model family. An
      // open model served by a provider that ignores the schema returns free
      // text, which the router reads as "search". Requiring the parameter makes
      // OpenRouter pick an endpoint that honours it, or fail — and failing
      // falls back to the Claude default, which does.
      ...(req.responseSchema && isOverride ? { provider: { require_parameters: true } } : {}),
      // `strict` makes the provider enforce the shape rather than suggest it.
      // Verified working against anthropic/claude-haiku-4.5 through
      // OpenRouter's OpenAI-compatible endpoint.
      ...(req.responseSchema
        ? {
            response_format: {
              type: "json_schema",
              json_schema: {
                name: req.responseSchema.name,
                strict: true,
                schema: req.responseSchema.schema,
              },
            },
          }
        : {}),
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

  /**
   * Run `attempt` on the job's model; if that is an override and it fails for
   * any reason but credit, run it once more on the Claude default.
   */
  async function withFallback<T>(req: LlmRequest, attempt: (model: string) => Promise<T>): Promise<T> {
    const model = req.preferDefault ? defaultModelFor(req.job) : modelFor(req.job);
    const fallback = defaultModelFor(req.job);
    try {
      const result = await attempt(model);
      req.onModel?.(model);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (model === fallback || /HTTP 402/.test(message)) throw error;
      console.warn(
        JSON.stringify({ level: "warn", message: "model override failed, using default", job: req.job, model, fallback, error: message.slice(0, 300) }),
      );
      const result = await attempt(fallback);
      req.onModel?.(fallback);
      return result;
    }
  }

  async function completeWith(req: LlmRequest, model: string): Promise<string> {
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify(body(req, false, model)),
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
      req.onUsage?.({
        inputTokens: payload.usage?.prompt_tokens ?? 0,
        outputTokens: payload.usage?.completion_tokens ?? 0,
      });
      return text;
  }

  /** Open the stream; throws before the first byte if the request is refused,
   *  which is the only point a fallback is still invisible to the reader. */
  async function openStream(req: LlmRequest, model: string): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(ENDPOINT, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body(req, true, model)),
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
    return response;
  }

  return {
    complete(req) {
      return withFallback(req, (model) => completeWith(req, model));
    },

    stream(req) {
      // Returned as an async generator rather than assembled eagerly: the
      // whole point of streaming here is that source cards and prose reach the
      // reader while the answer is still being written.
      return (async function* () {
        const response = await withFallback(req, (model) => openStream(req, model));
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let inputTokens = 0;
        let outputTokens = 0;

        // `[DONE]` returns from inside the loop, so reporting has to happen on
        // the way out of either exit rather than after it.
        const report = () => req.onUsage?.({ inputTokens, outputTokens });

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
            if (data === "[DONE]") {
              report();
              return;
            }
            try {
              const frame = JSON.parse(data) as ChatResponse;
              // The usage frame arrives last and carries no choices, so it has
              // to be read before the delta check rather than instead of it.
              if (frame.usage) {
                inputTokens = frame.usage.prompt_tokens ?? inputTokens;
                outputTokens = frame.usage.completion_tokens ?? outputTokens;
              }
              const delta = frame.choices?.[0]?.delta?.content;
              if (delta) yield delta;
            } catch {
              // OpenRouter emits comment frames as keep-alives. Skipping an
              // unparseable frame is correct; failing the stream is not.
            }
          }
        }

        // Reached when the body ends without a `[DONE]` sentinel.
        report();
      })();
    },
  };
}
