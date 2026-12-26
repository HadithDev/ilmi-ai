/**
 * Grouping the same question asked in different words, and ranking the groups.
 *
 * In memory rather than in a vector store: a harvest is a few tens of thousands
 * of short questions, re-embedded from scratch each run for well under a cent
 * (bge-m3 at $0.01 per million tokens), so nothing needs to persist a vector
 * and nothing in retrieval should be able to find one. See adr-023.
 */

import { clusterPopularity } from "./text.ts";

export interface ClusterInput {
  /** Index into the caller's array; returned so the caller can map back. */
  index: number;
  engagement: number;
  vector: readonly number[];
}

export interface Assignment {
  index: number;
  /** Position in the returned cluster list. */
  cluster: number;
  similarity: number;
  leader: boolean;
}

/**
 * Leader clustering.
 *
 * Questions are visited most-engaged first. Each joins the nearest existing
 * leader if it is at least `threshold` similar, else becomes the leader of a new
 * cluster. Comparing to the leader, never to any member, stops chaining: with
 * A~B and B~C, A and C would merge although they may ask different things.
 * Visiting the most engaged first makes the leader — whose wording the cluster
 * carries — the phrasing most people responded to.
 *
 * Deterministic for a given input order and threshold, which keeps a re-run
 * comparable with the one before.
 */
export function leaderCluster(items: readonly ClusterInput[], threshold: number): Assignment[] {
  const order = [...items].sort((a, b) => b.engagement - a.engagement || a.index - b.index);
  const leaders: Float32Array[] = [];
  const out: Assignment[] = [];
  for (const item of order) {
    const v = unit(item.vector);
    let best = -1;
    let bestSim = -Infinity;
    for (let l = 0; l < leaders.length; l++) {
      const s = dot(v, leaders[l]!);
      if (s > bestSim) {
        bestSim = s;
        best = l;
      }
    }
    if (best >= 0 && bestSim >= threshold) {
      out.push({ index: item.index, cluster: best, similarity: bestSim, leader: false });
    } else {
      leaders.push(v);
      out.push({ index: item.index, cluster: leaders.length - 1, similarity: 1, leader: true });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

export interface Member {
  source: string;
  language: string;
  topics: readonly string[];
  engagement: number;
  askedAt?: Date | null;
}

export interface ClusterSummary {
  cluster: number;
  leaderIndex: number;
  size: number;
  sources: number;
  languages: string[];
  topics: string[];
  popularity: number;
  firstAsked: Date | null;
  lastAsked: Date | null;
}

/** One summary per cluster, sorted most popular first — that order is the rank. */
export function summarise(assignments: readonly Assignment[], members: readonly Member[]): ClusterSummary[] {
  const groups = new Map<number, Assignment[]>();
  for (const a of assignments) {
    const list = groups.get(a.cluster) ?? [];
    list.push(a);
    groups.set(a.cluster, list);
  }
  const out: ClusterSummary[] = [];
  for (const [cluster, list] of groups) {
    const ms = list.map((a) => members[a.index]!);
    const sources = new Set(ms.map((m) => m.source)).size;
    const topicCounts = new Map<string, number>();
    for (const m of ms) for (const t of m.topics) topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
    const dates = ms.map((m) => m.askedAt).filter((d): d is Date => d instanceof Date && !isNaN(+d));
    out.push({
      cluster,
      leaderIndex: list.find((a) => a.leader)!.index,
      size: ms.length,
      sources,
      languages: [...new Set(ms.map((m) => m.language))].sort(),
      topics: [...topicCounts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 5)
        .map(([t]) => t),
      popularity: clusterPopularity(ms.map((m) => m.engagement), sources),
      firstAsked: dates.length ? new Date(Math.min(...dates.map(Number))) : null,
      lastAsked: dates.length ? new Date(Math.max(...dates.map(Number))) : null,
    });
  }
  return out.sort((a, b) => b.popularity - a.popularity || a.cluster - b.cluster);
}

function unit(v: readonly number[]): Float32Array {
  let norm = 0;
  for (const x of v) norm += x * x;
  const n = Math.sqrt(norm) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n;
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
