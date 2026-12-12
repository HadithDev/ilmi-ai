/**
 * Multi-step retrieval — looking again, and looking sideways.
 *
 * One search was the whole of retrieval. Whatever it returned was all the
 * evidence an answer would ever have, and the judge that decides whether the
 * evidence sufficed could only *report* that it had not. This closes that
 * loop: the model reads what came back, says what is missing, and searches
 * again for it.
 *
 * Two moves, and they are different in kind:
 *
 *   SEARCH    a new query, written by something that has read the last
 *             results. Finds narrations that share meaning with a phrasing
 *             nobody had thought of yet.
 *
 *   TRAVERSE  expand from what was found, along relationships the CORPUS
 *             asserts rather than ones an embedding inferred. The kitab a
 *             compiler put a narration in is a judgement about what belongs
 *             together, twelve centuries older than any vector — and two
 *             narrations in one kitab may share no vocabulary at all, so
 *             vector search structurally cannot reach it.
 *
 * ── Why it is capped ───────────────────────────────────────────────────────
 * Three rounds. An uncapped loop is how one question costs twenty dollars and
 * takes four minutes, and the marginal round is worth progressively less: if
 * two rounds and a traversal have not found the evidence, a third rarely does
 * — the corpus usually does not contain it, and saying so is a correct answer.
 */

import type { Language } from "@ilmi/contracts";
import type { Database } from "../db/client.ts";
import { hydrate, kitabSiblings, sharedNarrator } from "../corpus/queries.ts";
import type { LlmClient } from "../llm/client.ts";
import type { TokenUsage } from "../llm/usage.ts";
import type {
  RetrievalQuery,
  RetrievalResult,
  RetrievedHadith,
  Retriever,
} from "./types.ts";

export interface AgenticRetrieverDeps {
  /** The single-shot retriever. Every round is one of its searches. */
  base: Retriever;
  db: Database;
  llm: LlmClient;
  /** Rounds of SEARCH, not counting the first. Default 2, so three searches. */
  maxRounds?: number;
  /** Narrations traversal may add. Kept small — it is unranked. */
  traversalLimit?: number;
}

const DEFAULT_MAX_ROUNDS = 2;
const DEFAULT_TRAVERSAL_LIMIT = 6;

export function createAgenticRetriever(deps: AgenticRetrieverDeps): Retriever {
  const expander = createEvidenceExpander(deps);

  return {
    async retrieve(query: RetrievalQuery): Promise<RetrievalResult> {
      // Round one is always the question as asked. Rewriting it before trying
      // it would mean never learning what it retrieves on its own, and the
      // measured scores this system is tuned against were all taken that way.
      const result = await deps.base.retrieve(query);
      return expander.expand(query, result.hadiths, [query.question]);
    },
  };
}

/**
 * Look again from evidence already in hand: gap-driven search rounds, then
 * one hop of traversal.
 *
 * Split out of the retriever so the agent can run it after its own first
 * round — the agent searches several phrasings at once and then wants exactly
 * this, without searching the raw question a second time. Only the agent's
 * detailed depth uses it; a concise answer stops after the first round.
 */
export interface EvidenceExpander {
  expand(
    query: RetrievalQuery,
    seeds: readonly RetrievedHadith[],
    alreadyTried: readonly string[],
    onUsage?: (usage: TokenUsage) => void,
    /** Narrower than the expander's own settings, for a second look that
     *  should stay cheap: one round, no traversal. */
    options?: { maxRounds?: number; traverse?: boolean },
  ): Promise<RetrievalResult>;
}

export function createEvidenceExpander(deps: AgenticRetrieverDeps): EvidenceExpander {
  const maxRounds = deps.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const traversalLimit = deps.traversalLimit ?? DEFAULT_TRAVERSAL_LIMIT;

  return {
    async expand(query, seeds, alreadyTried, onUsage, options) {
      const rounds = Math.min(options?.maxRounds ?? maxRounds, maxRounds);
      const found = new Map<string, RetrievedHadith>();
      const steps: RetrievalResult["steps"] = [];
      const queriesTried: string[] = [...alreadyTried];
      for (const h of seeds) found.set(h.hadithId, h);

      for (let round = 0; round < rounds; round += 1) {
        const gap = await nextQuery(deps.llm, query.question, [...found.values()], queriesTried, onUsage);
        // `null` means the model judged the evidence adequate. Trusting it to
        // stop is what keeps the common case to one search; the cap is for
        // when it will not.
        if (!gap) break;

        queriesTried.push(gap);
        const more = await deps.base.retrieve({ ...query, question: gap });

        let added = 0;
        for (const h of more.hadiths) {
          if (found.has(h.hadithId)) continue;
          found.set(h.hadithId, h);
          added += 1;
        }
        steps.push({ from: query.question, edge: `search:${gap}`, to: `${added} new`, status: "verified" });

        // A round that found nothing new will not find anything next time
        // either — the model is circling a phrasing the corpus does not
        // answer. Stopping is cheaper and no less correct.
        if (added === 0) break;
      }

      // Traversal last, over everything the searches found. Doing it per
      // round would expand from narrations later rounds might displace, and
      // would multiply the same siblings three times over.
      const expanded = options?.traverse === false ? [] : await traverse(deps.db, [...found.values()], traversalLimit);
      for (const { hadith, why } of expanded) {
        if (found.has(hadith.hadithId)) continue;
        found.set(hadith.hadithId, hadith);
        steps.push({ from: why.from, edge: why.edge, to: hadith.hadithId, status: "verified" });
      }

      // Search order first, traversal appended. A traversed narration was
      // never scored against the question — it arrived because the corpus
      // says it belongs with something that was — so ranking it among scored
      // results would be inventing a score it does not have. The sort is
      // stable, so seeds keep the order the caller gave them.
      const ordered = [...found.values()].sort((a, b) => b.score - a.score);

      return { hadiths: ordered.slice(0, query.limit), steps };
    },
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Deciding what to look for next
 * ────────────────────────────────────────────────────────────────────────── */

const PLANNER_SYSTEM = [
  "You decide whether a set of narrations answers a question, and if not, what",
  "to search for next. You never answer the question yourself.",
  "",
  "Reply with EITHER:",
  "  ENOUGH",
  "    — the narrations address what was asked.",
  "  SEARCH: <query>",
  "    — they do not, and this is what is missing.",
  "",
  "A good next query names the thing the narrations did not cover, in the",
  "vocabulary the SOURCES would use rather than the vocabulary of the question.",
  "Someone asking whether eating by mistake breaks a fast is asking about",
  "intention — niyyah — and the word will not be in their question.",
  "",
  "Do not repeat a query that has already been tried.",
  "Prefer ENOUGH when the evidence is adequate: another search costs money and",
  "time, and padding an answer with loosely related narrations makes it worse.",
].join("\n");

async function nextQuery(
  llm: LlmClient,
  question: string,
  found: readonly RetrievedHadith[],
  alreadyTried: readonly string[],
  onUsage?: (usage: TokenUsage) => void,
): Promise<string | null> {
  try {
    const rendered = found.length
      ? found
          .map((h, i) => `[${i + 1}] ${h.reference}\n${h.text.en ?? h.text.ar ?? h.text.ur ?? ""}`)
          .join("\n\n")
      : "(nothing found)";

    const reply = await llm.complete({
      job: "reflection",
      system: PLANNER_SYSTEM,
      messages: [
        {
          role: "user",
          content:
            `Question: ${question}\n\n` +
            `Already searched: ${alreadyTried.join(" | ")}\n\n` +
            `Narrations so far:\n${rendered}`,
        },
      ],
      ...(onUsage ? { onUsage } : {}),
    });

    const text = reply.trim();
    if (/^enough/i.test(text)) return null;

    const match = /^search:\s*(.+)$/im.exec(text);
    const next = match?.[1]?.trim();
    if (!next) return null;

    // A repeated query would retrieve the same narrations and burn a round.
    if (alreadyTried.some((q) => q.toLowerCase() === next.toLowerCase())) return null;
    return next;
  } catch {
    // A failed planner must not invent a search. Stopping leaves the evidence
    // found so far, which is a worse answer than it might have been and a far
    // better one than evidence chosen by an error path.
    return null;
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Traversal
 * ────────────────────────────────────────────────────────────────────────── */

interface Expansion {
  hadith: RetrievedHadith;
  why: { from: string; edge: string };
}

/**
 * Pull in what the corpus says belongs with what was found.
 *
 * Both hops are one deep. Deep chain analysis — whether two isnads meet,
 * whether a chain holds end to end — is many hops and genuinely wants a graph;
 * it is a research question rather than a retrieval one, and no answer here
 * needs it.
 *
 * Everything returned went through the same gate as a searched narration: the
 * SQL requires it to be enriched, and `hydrate` only returns what exists. A
 * traversed narration reaches the answer on the corpus's authority, so it must
 * not reach it on weaker terms than a searched one.
 */
async function traverse(
  db: Database,
  seeds: readonly RetrievedHadith[],
  limit: number,
): Promise<Expansion[]> {
  if (seeds.length === 0 || limit <= 0) return [];

  const seedIds = seeds.map((h) => h.hadithId as string);
  const hydratedSeeds = await hydrate(db, seedIds);

  const chapterKeys = [...new Set(
    [...hydratedSeeds.values()].map((s) => s.chapterKey).filter((k): k is string => !!k),
  )];

  const [siblings, byNarrator] = await Promise.all([
    kitabSiblings(db, chapterKeys, { exclude: seedIds, limit }),
    sharedNarrator(db, seedIds, { exclude: seedIds, limit }),
  ]);

  // Kitab first: a compiler's grouping is a stronger signal of topical
  // relevance than a shared narrator, who may have transmitted on everything.
  const ids = [...new Set([...siblings, ...byNarrator])].slice(0, limit);
  if (ids.length === 0) return [];

  const nodes = await hydrate(db, ids);
  const siblingSet = new Set(siblings);

  const out: Expansion[] = [];
  for (const id of ids) {
    const node = nodes.get(id);
    if (!node) continue;
    if (!node.matnAr && !node.matnEn && !node.matnUr) continue;

    const text: Partial<Record<Language, string>> = {};
    if (node.matnAr) text.ar = node.matnAr;
    if (node.matnEn) text.en = node.matnEn;
    if (node.matnUr) text.ur = node.matnUr;

    out.push({
      hadith: {
        hadithId: node.hadithId as RetrievedHadith["hadithId"],
        reference: node.reference,
        collection: node.collection,
        ...(node.chapterName ? { chapterName: node.chapterName } : {}),
        grade: node.grade as RetrievedHadith["grade"],
        gradeAssessed: node.gradeAssessed,
        ...(node.verificationEn ? { verification: node.verificationEn } : {}),
        text,
        ...(node.isnadEn ? { isnadText: node.isnadEn } : {}),
        // Zero, not a borrowed score. This narration was never ranked against
        // the question — it is here because the corpus connects it to one that
        // was. A fabricated score would let it outrank searched evidence.
        score: 0,
        // The path is the justification. A traversed narration has no
        // similarity to show, so what it owes the reader instead is WHY it is
        // here: which narration it hangs off, and on what relationship.
        via: {
          kind: "traversal",
          from: (seedIds[0] ?? "") as RetrievedHadith["hadithId"],
          edge: siblingSet.has(id) ? "same kitab" : "shared narrator",
          // `verified` because the relationship is upstream's own — a kitab
          // assignment and a narrator attribution both come from the source,
          // not from anything this system inferred. A `derived` edge would
          // have to fail the tier check.
          status: "verified" as const,
        },
      } as RetrievedHadith,
      why: {
        from: seedIds[0] ?? "",
        edge: siblingSet.has(id) ? "same kitab" : "shared narrator",
      },
    });
  }
  return out;
}
