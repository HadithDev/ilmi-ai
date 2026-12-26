/**
 * OpenRouter chat: the only model client.
 *
 * Every model is open-weight and reached through OpenRouter, which also
 * serves embeddings on the same key: one key, one bill, one provider to swap.
 * Claude was the default until 2026-12-13 and the fallback until 2026-12-26,
 * when it was removed (adr-027).
 */

import { UpstreamError } from "../errors.ts";
import { JOB_CONFIG, LOW_EFFORT_HEADROOM, REASONING_MANDATORY, capFor, type Effort, type Job } from "./models.ts";
import type { LlmClient, LlmRequest } from "./client.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

/** The model a job uses when no `MODEL_<JOB>` override is set. */
export function defaultOpenRouterModel(job: Job): string {
  return JOB_CONFIG[job].model;
}

/** The model a job falls back to when its primary fails. */
export function fallbackOpenRouterModel(job: Job): string {
  return JOB_CONFIG[job].fallback;
}

/**
 * Jobs that could use the batch tier — currently none, and that is a finding
 * rather than an omission.
 *
 * `:batch` halves the price and enrichment has no latency requirement, so it
 * looked like free money. It is not reachable this way: OpenRouter refuses it
 * outright with "<model>:batch cannot be used with the chat/completions
 * endpoint" (measured with Haiku 4.5, the enrichment model at the time).
 * The batch tier is a SEPARATE asynchronous API
 * with its own submit-and-poll shape, not a model-id suffix.
 *
 * Worth revisiting for a corpus-wide pass, where halving the largest model
 * cost in the system is worth building a second code path for. Not worth it
 * for a run of fifty.
 */
const BATCHABLE: ReadonlySet<Job> = new Set<Job>();

interface ChatResponse {
  choices?: { finish_reason?: string; message?: { content?: string }; delta?: { content?: string } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    cost?: number;
  };
  error?: { message?: string };
}

export interface OpenRouterChatConfig {
  apiKey: string;
  /**
   * Any OpenRouter model id per job, replacing that job's default. Set from
   * `MODEL_<JOB>` env vars, which the deploy writes from infra/ecs/models.json
   * (adr-018, adr-019).
   *
   * A model that fails is retried once on the job's fallback (another open
   * model, `JOB_CONFIG.fallback`) and logged. A mistyped id is a 400 on every
   * call, and an answer from the fallback is far better than no answer while
   * someone finds the typo in the logs. A 402 (out of credit) is not retried:
   * the fallback would be refused for the same reason.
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
  /** Known models that cannot stop reasoning, plus any that say so. */
  const mustReason = new Set<string>(REASONING_MANDATORY);

  function modelFor(job: Job): string {
    const id = overrides[job] ?? JOB_CONFIG[job].model;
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
    const wanted: Effort | null = req.effort === undefined ? JOB_CONFIG[req.job].effort : req.effort;
    const { temperature } = JOB_CONFIG[req.job];
    const effort: Effort | null = wanted ?? (mustReason.has(model) ? "low" : null);

    return {
      model,
      max_tokens: capFor(req) + (effort === "low" ? LOW_EFFORT_HEADROOM : 0),
      ...(temperature === undefined ? {} : { temperature }),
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
              : // A content-block array: flatten the text blocks, which is
                // all this system ever sends.
                m.content
                  .map((b) => ("text" in b ? b.text : ""))
                  .filter(Boolean)
                  .join("\n"),
        })),
      ],
      // Always sent. Omitting it means the model's own default, which for the
      // open models is to reason at high or max effort, spending the token cap
      // and most of the wait before the first visible word.
      reasoning: effort ? { effort } : { enabled: false },
      // Structured output is supported per ENDPOINT, not per model family. An
      // open model served by a provider that ignores the schema returns free
      // text, which the router reads as "search". Requiring the parameter makes
      // OpenRouter pick an endpoint that honours it, or fail — and failing
      // tries the fallback model, under the same requirement.
      ...(req.responseSchema ? { provider: { require_parameters: true } } : {}),
      // `strict` makes the provider enforce the shape rather than suggest it.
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

  /** The models to try, in order: two different ones, both open-weight. */
  function modelsFor(req: LlmRequest): string[] {
    const primary = modelFor(req.job);
    const { model, fallback } = JOB_CONFIG[req.job];
    // An override may name the job's own fallback; the default then backs it up.
    const second = primary === fallback ? model : fallback;
    return req.useFallback ? [second, primary] : [primary, second];
  }

  /** One attempt, repeated once if the model says it cannot stop reasoning. */
  async function attemptOn<T>(model: string, attempt: (model: string) => Promise<T>): Promise<T> {
    try {
      return await attempt(model);
    } catch (error) {
      const refused = error instanceof Error && /reasoning is mandatory/i.test(error.message);
      if (!refused || mustReason.has(model)) throw error;
      mustReason.add(model);
      return attempt(model);
    }
  }

  /**
   * Run `attempt` on the first model; if it fails for any reason but credit,
   * run it once more on the second.
   */
  async function withFallback<T>(req: LlmRequest, attempt: (model: string) => Promise<T>): Promise<T> {
    const [first, second] = modelsFor(req) as [string, string];
    try {
      const result = await attemptOn(first, attempt);
      req.onModel?.(first);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/HTTP 402/.test(message)) throw error;
      console.warn(
        JSON.stringify({ level: "warn", message: "model failed, using fallback", job: req.job, model: first, fallback: second, error: message.slice(0, 300) }),
      );
      const result = await attemptOn(second, attempt);
      req.onModel?.(second);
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
      // Empty as well as absent: a model that spent its whole cap thinking
      // returns "", which is a failure and not an answer.
      if (typeof text !== "string" || !text.trim()) {
        const used = payload.usage;
        throw new UpstreamError(
          `Model returned no text content (finish ${payload.choices?.[0]?.finish_reason ?? "unknown"}, ` +
            `${used?.completion_tokens ?? "?"} tokens written, ${used?.completion_tokens_details?.reasoning_tokens ?? "?"} of them thinking)`,
          "openrouter",
        );
      }
      req.onUsage?.(
        {
          inputTokens: payload.usage?.prompt_tokens ?? 0,
          outputTokens: payload.usage?.completion_tokens ?? 0,
        },
        { model, costUsd: payload.usage?.cost },
      );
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
        let served = "";
        const response = await withFallback(req, (model) => {
          served = model;
          return openStream(req, model);
        });
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let inputTokens = 0;
        let outputTokens = 0;
        let costUsd: number | undefined;

        // `[DONE]` returns from inside the loop, so reporting has to happen on
        // the way out of either exit rather than after it.
        const report = () => req.onUsage?.({ inputTokens, outputTokens }, { model: served, costUsd });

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
                costUsd = frame.usage.cost ?? costUsd;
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
