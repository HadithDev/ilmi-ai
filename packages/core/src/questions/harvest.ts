/**
 * One harvest: collect from every source, upsert, embed, cluster, rank, store.
 * See adr-021 and .claude/kb/domain/question-bank.md.
 */

import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { askedQuestionClusters, askedQuestions, questionHarvests } from "../db/schema.ts";
import type { EmbeddingProvider } from "../embeddings/types.ts";
import { leaderCluster, summarise } from "./cluster.ts";
import type { QuestionSource } from "./sources.ts";
import { cleanQuestion, detectLanguage, percentiles, rawEngagement, type CollectedQuestion } from "./text.ts";

export interface HarvestOptions {
  /** Per source, per run. Stops a misbehaving source from filling the table. */
  sourceLimit: number;
  /**
   * Cosine similarity at which a question joins a cluster's leader. 0.80 for
   * bge-m3 is a starting guess, not a measurement — the run prints the pairs
   * either side of it so it can be tuned (domain/question-bank).
   */
  threshold: number;
  log?: (line: string) => void;
}

export interface SourceReport {
  source: string;
  collected: number;
  kept: number;
  removed: number;
  error?: string;
}

export interface HarvestReport {
  harvestId: number;
  sources: SourceReport[];
  questions: number;
  clusters: number;
  /** Members that joined a leader with a similarity close to the threshold, for tuning it. */
  borderline: Array<{ leader: string; member: string; similarity: number }>;
}

const UPSERT_BATCH = 500;

export async function harvestQuestions(
  db: Database,
  sources: readonly QuestionSource[],
  embeddings: EmbeddingProvider,
  options: HarvestOptions,
): Promise<HarvestReport> {
  const log = options.log ?? (() => {});
  const [run] = await db.insert(questionHarvests).values({}).returning({ id: questionHarvests.id });
  const harvestId = run!.id;
  try {
    const report: HarvestReport = { harvestId, sources: [], questions: 0, clusters: 0, borderline: [] };
    for (const source of sources) {
      const r = await collectOne(db, source, options.sourceLimit);
      log(`${r.source}: collected ${r.collected}, kept ${r.kept}, removed ${r.removed}${r.error ? `, ERROR ${r.error}` : ""}`);
      report.sources.push(r);
    }

    const rows = await db
      .select()
      .from(askedQuestions)
      .orderBy(asc(askedQuestions.id));
    report.questions = rows.length;
    if (!rows.length) throw new Error("no questions collected from any source");

    log(`embedding ${rows.length} questions with ${embeddings.model}`);
    const vectors: number[][] = [];
    for (let i = 0; i < rows.length; i += embeddings.maxBatch) {
      const batch = rows.slice(i, i + embeddings.maxBatch);
      vectors.push(...(await embeddings.embed(batch.map((r) => r.question), { role: "query" })));
    }

    log(`clustering at threshold ${options.threshold}`);
    const assignments = leaderCluster(
      rows.map((r, index) => ({ index, engagement: r.engagement, vector: vectors[index]! })),
      options.threshold,
    );
    const summaries = summarise(
      assignments,
      rows.map((r) => ({ source: r.source, language: r.language, topics: r.topics, engagement: r.engagement, askedAt: r.askedAt })),
    );
    report.clusters = summaries.length;
    report.borderline = assignments
      .filter((a) => !a.leader && a.similarity < options.threshold + 0.03)
      .sort((a, b) => a.similarity - b.similarity)
      .slice(0, 20)
      .map((a) => ({
        leader: rows[summaries.find((s) => s.cluster === a.cluster)!.leaderIndex]!.question,
        member: rows[a.index]!.question,
        similarity: round(a.similarity),
      }));

    // One transaction, so a reader sees the old ranking until the new one is whole.
    await db.transaction(async (tx) => {
      await tx.update(askedQuestions).set({ clusterId: null, similarity: null });
      await tx.delete(askedQuestionClusters);
      const ids = new Map<number, number>();
      for (let i = 0; i < summaries.length; i += UPSERT_BATCH) {
        const chunk = summaries.slice(i, i + UPSERT_BATCH);
        const inserted = await tx
          .insert(askedQuestionClusters)
          .values(
            chunk.map((s, j) => ({
              rank: i + j + 1,
              canonical: rows[s.leaderIndex]!.question,
              languages: s.languages,
              topics: s.topics,
              size: s.size,
              sources: s.sources,
              popularity: s.popularity,
              firstAsked: s.firstAsked,
              lastAsked: s.lastAsked,
            })),
          )
          .returning({ id: askedQuestionClusters.id });
        chunk.forEach((s, j) => ids.set(s.cluster, inserted[j]!.id));
      }
      // Grouped by cluster: one UPDATE per cluster, not one per question.
      const byCluster = new Map<number, Array<{ id: number; similarity: number }>>();
      for (const a of assignments) {
        const list = byCluster.get(a.cluster) ?? [];
        list.push({ id: rows[a.index]!.id, similarity: a.similarity });
        byCluster.set(a.cluster, list);
      }
      for (const [cluster, members] of byCluster) {
        await tx.execute(sql`
          UPDATE asked_questions AS q SET cluster_id = ${ids.get(cluster)!}, similarity = m.similarity
            FROM jsonb_to_recordset(${JSON.stringify(members)}::jsonb) AS m(id int, similarity real)
           WHERE q.id = m.id`);
      }
    });

    await db
      .update(questionHarvests)
      .set({ finishedAt: new Date(), report })
      .where(eq(questionHarvests.id, harvestId));
    return report;
  } catch (e) {
    await db
      .update(questionHarvests)
      .set({ finishedAt: new Date(), error: String((e as Error)?.message ?? e) })
      .where(eq(questionHarvests.id, harvestId));
    throw e;
  }
}

/** One source in, upserted. A failing source is reported; the harvest goes on. */
export async function collectOne(db: Database, source: QuestionSource, limit: number): Promise<SourceReport> {
  const report: SourceReport = { source: source.name, collected: 0, kept: 0, removed: 0 };
  const started = new Date();
  const items: CollectedQuestion[] = [];
  let complete = false;
  try {
    for await (const raw of source.collect(limit)) {
      report.collected++;
      const question = cleanQuestion(raw.question);
      const language = question ? detectLanguage(question, raw.language) : null;
      if (question && language) items.push({ ...raw, question, language });
    }
    complete = report.collected < limit;
  } catch (e) {
    report.error = String((e as Error)?.message ?? e);
  }

  const engagement = percentiles(items.map(rawEngagement));
  for (let i = 0; i < items.length; i += UPSERT_BATCH) {
    const chunk = items.slice(i, i + UPSERT_BATCH);
    const values = chunk.map((q, j) => ({
      source: q.source,
      sourceId: q.sourceId,
      url: q.url ?? null,
      question: q.question,
      language: q.language!,
      topics: (q.topics ?? []).slice(0, 10),
      askedAt: q.askedAt ?? null,
      score: q.score ?? null,
      answers: q.answers ?? null,
      views: q.views ?? null,
      engagement: engagement[i + j]!,
      collectedAt: new Date(),
    }));
    // An importer is an UPDATE path: every field the insert writes, the update
    // writes too, or a re-harvest keeps stale numbers forever.
    const done = await db
      .insert(askedQuestions)
      .values(values)
      .onConflictDoUpdate({
        target: [askedQuestions.source, askedQuestions.sourceId],
        set: {
          url: sql`excluded.url`,
          question: sql`excluded.question`,
          language: sql`excluded.language`,
          topics: sql`excluded.topics`,
          askedAt: sql`excluded.asked_at`,
          score: sql`excluded.score`,
          answers: sql`excluded.answers`,
          views: sql`excluded.views`,
          engagement: sql`excluded.engagement`,
          collectedAt: sql`excluded.collected_at`,
        },
      })
      .returning({ id: askedQuestions.id });
    report.kept += done.length;
  }

  // A question the source no longer has was deleted there, so it goes here
  // too — but only after a full, error-free pass. A partial one would delete
  // everything it did not reach.
  if (complete && !report.error && items.length) {
    const removed = await db
      .delete(askedQuestions)
      .where(and(eq(askedQuestions.source, source.name), lt(askedQuestions.collectedAt, started)))
      .returning({ id: askedQuestions.id });
    report.removed = removed.length;
  }
  return report;
}

/** The ranking, with up to three wordings per cluster and where each was asked. */
export async function topAskedQuestions(db: Database, limit: number) {
  const clusters = await db
    .select()
    .from(askedQuestionClusters)
    .orderBy(asc(askedQuestionClusters.rank))
    .limit(limit);
  const out = [];
  for (const c of clusters) {
    const examples = await db
      .select({
        question: askedQuestions.question,
        source: askedQuestions.source,
        url: askedQuestions.url,
        language: askedQuestions.language,
      })
      .from(askedQuestions)
      .where(eq(askedQuestions.clusterId, c.id))
      .orderBy(desc(askedQuestions.engagement), asc(askedQuestions.id))
      .limit(3);
    out.push({ ...c, examples });
  }
  return out;
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
