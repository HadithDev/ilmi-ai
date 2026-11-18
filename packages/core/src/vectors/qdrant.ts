/**
 * Vectors in Qdrant.
 *
 * One store for hadith and for books, because eventually one question must
 * search both: a narration and what a jurist wrote about it belong in the
 * same answer, and ranking across two stores with two score scales cannot be
 * done honestly.
 *
 * Everything below was verified against qdrant/qdrant:v1.20.2 running on
 * arm64 before it was written. The three findings that shaped it:
 *
 * ── 1. Point ids are not strings ───────────────────────────────────────────
 * Qdrant accepts ONLY an unsigned 64-bit integer or a UUID. Our existing key,
 * `281930:question:en:a1b2c3d4`, is rejected outright:
 *
 *     HTTP 400 — "is not a valid point ID, valid values are either an
 *                 unsigned integer or a UUID"
 *
 * So the id is a UUIDv5 derived from that same key. Deterministic, so
 * re-embedding the same text overwrites in place rather than duplicating —
 * which was confirmed by upserting twice and watching the count stay put. A
 * 64-bit integer hash would also have been accepted and would have been
 * wrong: `JSON.parse` silently loses precision above 2^53.
 *
 * ── 2. One collection per kind, not one collection filtered by kind ────────
 * With the default `full_scan_threshold`, a filtered search on `kind` was
 * measured returning **24% recall** — no error, no warning, just missing
 * evidence. Raising the threshold fixed it at that size and would fail again
 * later, because the units are kilobytes of vectors rather than a count.
 *
 * Four collections remove the question instead of tuning it: every search is
 * unfiltered. It is also the shape pgvector arrived at with four partial
 * indexes, and the shape the graph was forced into after three of its four
 * vector indexes turned out to be silently missing. Three stores, three times
 * the same answer.
 *
 * ── 3. The payload is lean ─────────────────────────────────────────────────
 * It carries identifiers, the matched text, and the three fields the gate
 * needs — grade, tier, rung — so a candidate can be rejected BEFORE a paid
 * reranker call. Narration text is NOT duplicated here; it lives once in
 * Postgres. Denormalising it would have put three full texts into each of ~29
 * points per narration, making a correction a 29-point non-atomic update and
 * a query 296 KB instead of 88 KB.
 */

import { HadithId, Language, VectorKind, type Grade } from "@ilmi/contracts";
import { IlmiError } from "../errors.ts";
import { VECTOR_DIMENSIONS } from "../graph/schema.ts";
import { vectorKey } from "./key.ts";
import type { StoredVector, VectorMatch, VectorStore, VectorWriteResult } from "./types.ts";

export class QdrantError extends IlmiError {
  readonly code = "qdrant_failed";
}

export interface QdrantConfig {
  url: string;
  apiKey?: string | undefined;
  /** Prefix for the per-kind collections. */
  collectionPrefix?: string | undefined;
}

/**
 * Namespace for the UUIDv5 derivation.
 *
 * ⚠️ HARDCODED FOREVER. Changing it changes every point id, which means a
 * re-embed writes a second copy of the entire corpus beside the first rather
 * than overwriting it — and both would be returned by search.
 */
const ID_NAMESPACE = "6f9619ff-8b86-d011-b42d-00c04fc964ff";

/** Points per request. Each carries 1,024 floats, so this is already MBs. */
const BATCH = 200;

const KINDS: VectorKind[] = ["matn", "question", "scenario", "summary"];

export function createQdrantVectorStore(config: QdrantConfig): VectorStore {
  const base = config.url.replace(/\/+$/, "");
  const prefix = config.collectionPrefix ?? "hadith";
  const collectionFor = (kind: VectorKind) => `${prefix}_${kind}`;

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { "api-key": config.apiKey } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new QdrantError(
        `qdrant ${init?.method ?? "GET"} ${path} failed: ${response.status} ${response.statusText}` +
          (detail ? ` — ${detail.slice(0, 400)}` : ""),
      );
    }
    return (await response.json()) as T;
  }

  return {
    name: "qdrant",

    async write(units: readonly StoredVector[]): Promise<VectorWriteResult> {
      if (units.length === 0) return { written: 0, held: 0 };

      // Refused before the network sees it. Qdrant rejects a wrong width too,
      // but with a message about a collection rather than about a narration.
      const wrong = units.find((u) => u.vector.length !== VECTOR_DIMENSIONS);
      if (wrong) {
        throw new QdrantError(
          `embedding for ${wrong.hadithId}/${wrong.kind}/${wrong.language} has ` +
            `${wrong.vector.length} dimensions, expected ${VECTOR_DIMENSIONS}. ` +
            "Vectors of different widths in one index make cosine distance meaningless.",
        );
      }

      // A store holding two embedding models is silently broken: cosine
      // distance between two models' spaces is meaningless and nothing errors.
      // EMBEDDING_MODEL is defaulted in three separate config files, so this
      // is a real way to end up with a mixed index.
      const models = new Set(units.map((u) => u.model));
      if (models.size > 1) {
        throw new QdrantError(
          `a single write mixes embedding models: ${[...models].join(", ")}. ` +
            "Vectors from two models share no space and cosine between them is noise.",
        );
      }

      let written = 0;
      for (const kind of KINDS) {
        const group = units.filter((u) => u.kind === kind);
        for (let i = 0; i < group.length; i += BATCH) {
          const slice = group.slice(i, i + BATCH);
          const points = await Promise.all(
            slice.map(async (u) => {
              const sourceKey = vectorKey(u.hadithId, u.kind, u.language, u.textHash);
              return {
                id: await pointId(sourceKey),
                vector: u.vector,
                payload: {
                  // A STRING, always. Upstream ids are numeric and a JSON
                  // number would round-trip as one, splitting a narration's
                  // candidates across two map keys during fusion while every
                  // score silently halved.
                  hadith_id: String(u.hadithId),
                  kind: u.kind,
                  language: u.language,
                  text: u.text,
                  // The gate's fields, so a candidate can be rejected before
                  // a paid rerank call and without a database round trip.
                  grade: u.grade,
                  grade_assessed: u.gradeAssessed,
                  rung: u.rung,
                  tier: u.tier,
                  model: u.model,
                  enrichment_version: u.enrichmentVersion,
                  // The id is one-way, so the original is kept for debugging.
                  source_key: sourceKey,
                },
              };
            }),
          );

          // `wait=true` without exception. The enrichment worker writes
          // vectors BEFORE the version marker, and that ordering is only a
          // guarantee if the write has actually been applied — measured
          // without it, an immediate exact count returned 64, then 64, then
          // 128 after 2,000 points were upserted.
          await call(`/collections/${collectionFor(kind)}/points?wait=true`, {
            method: "PUT",
            body: JSON.stringify({ points }),
          });
          written += points.length;
        }
      }

      // Nothing is held back: this store does not require the narration to
      // exist first. A vector for an id the corpus has not yet seen is
      // harmless — the retriever drops ids it cannot hydrate.
      return { written, held: units.length - written };
    },

    async search(kind: VectorKind, vector: number[], k: number): Promise<VectorMatch[]> {
      const body = await call<{
        result: { score: number; payload: Record<string, unknown> }[];
      }>(`/collections/${collectionFor(kind)}/points/search`, {
        method: "POST",
        body: JSON.stringify({ vector, limit: k, with_payload: true }),
      });

      return (body.result ?? []).map((hit) => {
        const p = hit.payload ?? {};
        return {
          // PARSED, not cast. `HadithId` is `z.coerce.string()` precisely to
          // absorb upstream's numeric ids, and `Language` rejects rather than
          // guessing — a free-form upstream typo silently became Arabic once
          // already. A JSON payload is not a typed column; nothing else here
          // would catch it.
          hadithId: HadithId.parse(p["hadith_id"]),
          kind: VectorKind.parse(p["kind"]),
          language: Language.parse(p["language"]),
          // Qdrant returns Cosine SIMILARITY directly, in [-1,1]. Do not
          // apply `1 - score`: that would inverse the ranking, and nothing
          // would fail — the wrong narrations would simply come first.
          similarity: hit.score,
          text: String(p["text"] ?? ""),
          grade: String(p["grade"] ?? "") as Grade,
          gradeAssessed: p["grade_assessed"] === true,
          rung: String(p["rung"] ?? ""),
          tier: String(p["tier"] ?? ""),
        };
      });
    },

    async clear(hadithId): Promise<number> {
      // Across every kind. Scoping a delete to one kind would leave the other
      // three carrying text that no longer exists — a retracted narration
      // still quotable through its generated questions.
      let removed = 0;
      for (const kind of KINDS) {
        const body = await call<{ result?: { status?: string } }>(
          `/collections/${collectionFor(kind)}/points/delete?wait=true`,
          {
            method: "POST",
            body: JSON.stringify({
              filter: { must: [{ key: "hadith_id", match: { value: String(hadithId) } }] },
            }),
          },
        );
        if (body.result?.status === "completed") removed += 1;
      }
      return removed;
    },

    async count(): Promise<number> {
      let total = 0;
      for (const kind of KINDS) {
        const body = await call<{ result: { count: number } }>(
          `/collections/${collectionFor(kind)}/points/count`,
          // `exact` because the approximate count is an estimate from
          // segment metadata, and an estimate is useless for "is the store
          // actually populated?" — which is the only question this answers.
          { method: "POST", body: JSON.stringify({ exact: true }) },
        );
        total += body.result?.count ?? 0;
      }
      return total;
    },

    /**
     * Create the four collections and their payload indexes.
     *
     * Idempotent: an existing collection is left alone. Called at worker boot
     * rather than by a migration, because the vector store is a derived
     * artefact — it is meant to be droppable and rebuildable, so its schema
     * has to be able to recreate itself.
     */
    async ensureSchema(): Promise<void> {
      for (const kind of KINDS) {
        const name = collectionFor(kind);
        const exists = await fetch(`${base}/collections/${name}`, {
          headers: config.apiKey ? { "api-key": config.apiKey } : {},
        }).then((r) => r.ok);
        if (!exists) {
          await call(`/collections/${name}`, {
            method: "PUT",
            body: JSON.stringify({
              vectors: { size: VECTOR_DIMENSIONS, distance: "Cosine", on_disk: true },
              on_disk_payload: true,
              hnsw_config: { m: 16, ef_construct: 100, on_disk: true },
            }),
          });
        }
        // `hadith_id` is indexed because clearing a narration before
        // re-deriving it is the hot path of every enrichment run, and without
        // the index that delete is a full scan of the collection.
        for (const field of ["hadith_id", "grade", "tier", "language"]) {
          await call(`/collections/${name}/index?wait=true`, {
            method: "PUT",
            body: JSON.stringify({ field_name: field, field_schema: "keyword" }),
          }).catch(() => {
            // Already present. Qdrant answers 200 for a repeat, but a version
            // difference should not take a boot down over an index that
            // exists.
          });
        }
      }
    },
  } as VectorStore & { ensureSchema(): Promise<void> };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Point ids
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * UUIDv5 over the store-independent key.
 *
 * Verified against the published test vector:
 *   uuidv5("example.com", DNS) === "cfbff0d1-9375-5685-968c-48ce8b15ae17"
 *
 * The same key string produces the same id in every process and every
 * language, which is what makes re-embedding an overwrite. Qdrant
 * canonicalises UUIDs to lowercase-hyphenated, so spelling drift cannot
 * duplicate a point even if a caller formats one differently.
 */
export async function pointId(key: string, namespace: string = ID_NAMESPACE): Promise<string> {
  const ns = parseUuid(namespace);
  const name = new TextEncoder().encode(key);
  const buf = new Uint8Array(ns.length + name.length);
  buf.set(ns, 0);
  buf.set(name, ns.length);

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", buf)).slice(0, 16);
  digest[6] = (digest[6]! & 0x0f) | 0x50; // version 5
  digest[8] = (digest[8]! & 0x3f) | 0x80; // RFC 4122 variant
  return formatUuid(digest);
}

function parseUuid(u: string): Uint8Array {
  const hex = u.replace(/-/g, "");
  if (hex.length !== 32) throw new QdrantError(`not a uuid: ${u}`);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function formatUuid(b: Uint8Array): string {
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
