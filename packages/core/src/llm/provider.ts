/**
 * Build the model client.
 *
 * OpenRouter is the only provider (adr-027): it serves every open model this
 * system uses and the embeddings, on one key. The `LLM_PROVIDER` switch and
 * the direct Anthropic path were removed with Claude on 2026-12-26.
 *
 * Fails at wiring time when the key is missing. A model client that constructs
 * and then throws on the first user question is much harder to diagnose than
 * one that refuses to start.
 */

import type { LlmClient } from "./client.ts";
import { createOpenRouterLlmClient } from "./openrouter.ts";
import type { Job } from "./models.ts";

export interface ProviderConfig {
  openrouterApiKey?: string | undefined;
  appUrl?: string | undefined;
  appName?: string | undefined;
  /** Per-job OpenRouter model ids, replacing the defaults in `JOB_CONFIG`. */
  models?: Partial<Record<Job, string>>;
}

export function createModelClient(config: ProviderConfig): LlmClient {
  if (!config.openrouterApiKey) {
    throw new Error("OPENROUTER_API_KEY is required");
  }
  return createOpenRouterLlmClient({
    apiKey: config.openrouterApiKey,
    ...(config.appUrl ? { appUrl: config.appUrl } : {}),
    ...(config.appName ? { appName: config.appName } : {}),
    ...(config.models ? { models: config.models } : {}),
  });
}
