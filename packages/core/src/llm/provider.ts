/**
 * Which provider serves model calls.
 *
 * One switch, read once at wiring time. Both providers implement the same
 * `LlmClient`, so no call site knows or cares which is behind it — which is
 * the property that makes a self-hosted deployment a config change rather
 * than a refactor.
 */

import { createLlmClient, type LlmClient } from "./client.ts";
import { createOpenRouterLlmClient } from "./openrouter.ts";
import type { Job } from "./models.ts";

export type LlmProvider = "openrouter" | "anthropic";

export interface ProviderConfig {
  provider?: LlmProvider;
  openrouterApiKey?: string | undefined;
  anthropicApiKey?: string | undefined;
  appUrl?: string | undefined;
  appName?: string | undefined;
  /** Per-job OpenRouter model ids. OpenRouter only. */
  models?: Partial<Record<Job, string>>;
}

/**
 * Build the client for the configured provider.
 *
 * Defaults to OpenRouter, deliberately: it is the key that exists, it serves
 * embeddings on the same credential, and it is the only path that does not
 * require a second vendor account. The direct Anthropic path is kept because
 * it is what the prompt-caching and adaptive-thinking parameters were written
 * against, and losing that would be a real regression if the account ever
 * exists.
 *
 * Fails at wiring time when the selected provider has no key. A model client
 * that constructs and then throws on the first user question is much harder to
 * diagnose than one that refuses to start.
 */
export function createModelClient(config: ProviderConfig): LlmClient {
  const provider = config.provider ?? "openrouter";

  if (provider === "anthropic") {
    if (!config.anthropicApiKey) {
      throw new Error(
        "LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY. Note that a placeholder " +
          "value counts as absent only if it is empty — a dummy key will construct " +
          "and fail on the first call instead.",
      );
    }
    return createLlmClient(config.anthropicApiKey);
  }

  if (!config.openrouterApiKey) {
    throw new Error("LLM_PROVIDER=openrouter requires OPENROUTER_API_KEY");
  }
  return createOpenRouterLlmClient({
    apiKey: config.openrouterApiKey,
    ...(config.appUrl ? { appUrl: config.appUrl } : {}),
    ...(config.appName ? { appName: config.appName } : {}),
    ...(config.models ? { models: config.models } : {}),
  });
}
