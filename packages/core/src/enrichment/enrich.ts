/**
 * Enriching one narration: the model call, validated.
 *
 * Offline, once per narration per `ENRICHMENT_VERSION`, and the single largest
 * model cost in the system — hundreds of thousands of calls for a full corpus.
 * Everything here is shaped by that: the cheapest model that holds the schema,
 * a cached stable prefix, and a batch tier on the provider.
 */

import {
  EnrichmentOutput,
  type EmbeddingUnit,
  type Language,
  type StoredEnrichment,
} from "@ilmi/contracts";
import { zodToJsonSchema } from "zod-to-json-schema";
import { UpstreamError } from "../errors.ts";
import type { LlmClient } from "../llm/client.ts";
import { JOB_CONFIG } from "../llm/models.ts";
import {
  ENRICHMENT_SYSTEM,
  ENRICHMENT_VERSION,
  enrichmentUserMessage,
  type EnrichmentInput,
} from "./prompt.ts";

/**
 * The output schema, as JSON Schema, for the provider to enforce.
 *
 * Derived from the zod schema at module load rather than written by hand: the
 * contract's stated purpose is that "what we asked for" and "what we accept"
 * cannot drift, and two hand-maintained copies always do.
 *
 * `$refStrategy: "none"` inlines everything. Providers vary in how well they
 * follow `$ref`, and an unresolved reference degrades to an unconstrained
 * object — which is the failure this exists to prevent.
 *
 * ┌─ `hadithId` is removed before the model sees this ─────────────────────┐
 * │ The worker already knows the id. Asking a model to echo an identifier  │
 * │ it has no knowledge of buys nothing and adds a failure mode — and it   │
 * │ did: `HadithId` is `z.coerce.string()`, which the derived schema       │
 * │ treats as OPTIONAL, so the model omitted it on roughly a fifth of      │
 * │ calls and those enrichments were discarded.                           │
 * │                                                                       │
 * │ Injected after parsing instead, which is both correct and cheaper —    │
 * │ one fewer field to generate on every call in the corpus.               │
 * └────────────────────────────────────────────────────────────────────────┘
 */
export const ENRICHMENT_JSON_SCHEMA = (() => {
  const full = zodToJsonSchema(EnrichmentOutput, {
    $refStrategy: "none",
    target: "jsonSchema7",
  }) as { properties?: Record<string, unknown>; required?: string[] };

  const { hadithId: _omitted, ...properties } = full.properties ?? {};
  return {
    ...full,
    properties,
    required: (full.required ?? []).filter((key) => key !== "hadithId"),
  } as Record<string, unknown>;
})();

export interface EnrichResult {
  stored: StoredEnrichment;
  /** Every text that gets its own vector, ready for the embedder. */
  units: EmbeddingUnit[];
}

/**
 * Enrich one narration.
 *
 * The output is validated against the same schema the model was given, so
 * "what we asked for" and "what we accept" cannot drift. A model that returns
 * something off-schema is a failure to surface, not to coerce — a half-filled
 * enrichment produces vectors for text nobody wrote.
 */
export async function enrichHadith(
  llm: LlmClient,
  input: EnrichmentInput,
): Promise<EnrichResult> {
  // Recorded with the output, so it has to be the model that answered, which
  // after a fallback is not the configured one.
  let model: string = JOB_CONFIG.enrichment.model;
  const raw = await llm.complete({
    job: "enrichment",
    system: ENRICHMENT_SYSTEM,
    messages: [{ role: "user", content: enrichmentUserMessage(input) }],
    responseSchema: { name: "enrichment", schema: ENRICHMENT_JSON_SCHEMA },
    onModel: (m) => { model = m; },
  });

  // The id is ours, not the model's — see ENRICHMENT_JSON_SCHEMA.
  const parsed = EnrichmentOutput.safeParse({
    ...(extractJson(raw) as object),
    hadithId: input.hadithId,
  });
  if (!parsed.success) {
    throw new UpstreamError(
      `enrichment for ${input.hadithId} did not match the schema: ` +
        JSON.stringify(parsed.error.flatten().fieldErrors),
      "enrichment",
    );
  }

  const output = parsed.data;

  return {
    stored: {
      output,
      enrichmentVersion: ENRICHMENT_VERSION,
      model,
      // Stamped by the caller rather than here: 'new Date()' is unavailable in
      // some execution contexts and a fixed clock makes this testable.
      producedAt: new Date().toISOString(),
    },
    units: unitsFor(input, output),
  };
}

/**
 * Every text on a narration that gets its own vector.
 *
 * Multiple vectors resolving to the same node, so any angle of approach finds
 * it: a direct quote hits `matn`, a real-world phrasing hits `question`, a
 * described situation hits `scenario`.
 *
 * `matn` comes from the verified translation, never from the summary — the
 * point of a matn vector is that it matches the actual wording.
 */
export function unitsFor(
  input: EnrichmentInput,
  output: EnrichmentOutput,
): EmbeddingUnit[] {
  const units: EmbeddingUnit[] = [];
  const push = (kind: EmbeddingUnit["kind"], language: Language, text: string) => {
    const trimmed = text.trim();
    // Empty strings are dropped rather than embedded. A zero-information
    // vector is still a point in the space and will match things.
    if (trimmed) {
      units.push({ hadithId: output.hadithId, kind, language, text: trimmed });
    }
  };

  for (const language of ["ar", "ur", "en"] as const) {
    const matn = input.matn[language];
    if (matn) push("matn", language, matn);

    push("summary", language, output.summary[language]);
    for (const q of output.answersQuestions[language]) push("question", language, q);
    for (const s of output.scenarios[language]) push("scenario", language, s);
  }

  return units;
}

/**
 * Pull the JSON object out of a model response.
 *
 * Structured output should return bare JSON, but a model occasionally wraps it
 * in a fenced block or a sentence of preamble. Recovering from that is worth a
 * few lines; failing a whole corpus pass on a stray "Here is the enrichment:"
 * is not.
 */
function extractJson(raw: string): unknown {
  const text = raw.trim();
  try {
    return JSON.parse(text);
  } catch {
    // Fenced block, or an object embedded in prose.
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
    const candidate = fenced?.[1] ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      throw new UpstreamError(
        `enrichment response was not JSON: ${text.slice(0, 200)}`,
        "enrichment",
      );
    }
  }
}
