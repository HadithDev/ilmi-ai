/**
 * The ask contract — one question in, one grounded answer out.
 *
 * Every channel (web, Telegram, external API) produces an `AskRequest` and
 * renders an `AskResponse`. They differ only in authentication and
 * presentation; the reasoning is identical, and forking it per channel is how
 * two versions of the truth get built by accident.
 *
 * The response is structured rather than prose so each channel can render it
 * natively — source cards on the web, compact references on Telegram, raw
 * JSON for external consumers.
 */

import { z } from "zod";
import { Grade, HadithId, Language, LocalisedText, Reference } from "./domain.ts";

/* ────────────────────────────────────────────────────────────────────────────
 * Request
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * How much interpretation the answer should carry.
 *
 * A student wants the references; someone with a real situation wants the
 * context around them. Mode drives retrieval depth as well as prose length —
 * `context` decomposes the question and traverses further than `cite` does.
 */
export const AnswerMode = z.enum([
  /** The relevant ahadith, translated and cited. Minimal prose. */
  "cite",
  /** What the ahadith collectively say, synthesised and tightly cited. */
  "explain",
  /** Full religious context for a described situation. */
  "context",
]);
export type AnswerMode = z.infer<typeof AnswerMode>;

export const AskRequest = z.object({
  question: z.string().min(1).max(4000),
  /** Language to answer in. Quoted hadith text always uses the verified
   *  translation; only the surrounding prose is generated in this language. */
  language: Language,
  mode: AnswerMode.default("explain"),
  /** Continues an existing thread. Absent starts a new one. */
  conversationId: z.string().uuid().optional(),
});
export type AskRequest = z.infer<typeof AskRequest>;

/* ────────────────────────────────────────────────────────────────────────────
 * Response
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * A hadith used to support the answer.
 *
 * Every claim in an answer ties to one of these. Source cards are always
 * visible — never folded behind a disclosure — because an answer whose
 * evidence is hidden is indistinguishable from an answer without any.
 */
export const Citation = z.object({
  hadithId: HadithId,
  reference: Reference,
  collection: z.string(),
  grade: Grade,
  /** Verified translations. The model does not re-translate sacred text. */
  text: LocalisedText,
  isnadText: z.string().optional(),
  /** What this hadith contributed, e.g. "the forgetfulness exception".
   *  Lets a reader check the citation actually supports the claim. */
  usedFor: z.string(),
});
export type Citation = z.infer<typeof Citation>;

/**
 * One hop of the path retrieval took through the graph.
 *
 * Emitted because the agent is traversing anyway, and showing a reader *how*
 * the evidence was reached is a genuine trust feature — as well as the only
 * practical way to debug a wrong answer after the fact.
 */
export const TraversalStep = z.object({
  from: z.string(),
  edge: z.string(),
  to: z.string(),
  /** Juristic edges are only ever traversed when `verified`. */
  status: z.enum(["verified", "derived"]),
});
export type TraversalStep = z.infer<typeof TraversalStep>;

/**
 * Whether the corpus actually supported an answer.
 *
 * `none` is a first-class outcome, not an error. If refusing looks like a
 * failure and answering looks like success, the system is under quiet pressure
 * to answer — so this is modelled explicitly and rendered as a designed state.
 */
export const Sufficiency = z.enum([
  /** Enough verified evidence to answer. */
  "sufficient",
  /** Some relevant evidence, but gaps worth stating plainly. */
  "partial",
  /** No verified evidence. The answer says so and cites nothing. */
  "none",
]);
export type Sufficiency = z.infer<typeof Sufficiency>;

export const AskResponse = z.object({
  conversationId: z.string().uuid(),
  /** Prose in the requested language only. Other languages appear inside
   *  citations, where they are verified translations rather than generation. */
  answer: z.string(),
  language: Language,
  mode: AnswerMode,
  citations: z.array(Citation),
  traversal: z.array(TraversalStep),
  sufficiency: Sufficiency,
  /**
   * Always present, never configurable.
   *
   * The platform provides religious context and evidence. It does not issue
   * rulings, and it does not resolve scholarly disagreement by choosing a
   * side. Enforced in the system prompt and in how every channel renders this.
   */
  disclaimer: z.literal("context-not-fatwa"),
});
export type AskResponse = z.infer<typeof AskResponse>;

/* ────────────────────────────────────────────────────────────────────────────
 * Streaming
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Server-sent events for a streaming answer.
 *
 * Citations are sent *before* the prose they support, so the UI can render
 * source cards as the answer types itself rather than making a reader wait to
 * discover what it was based on.
 */
export const AskStreamEvent = z.discriminatedUnion("type", [
  /** Retrieval progress, for the "searching…" state. */
  z.object({ type: z.literal("status"), stage: z.string() }),
  z.object({ type: z.literal("citations"), citations: z.array(Citation) }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), response: AskResponse }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type AskStreamEvent = z.infer<typeof AskStreamEvent>;
