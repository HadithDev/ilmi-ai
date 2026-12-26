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
import {
  detectLanguage,
  EpistemicRung,
  Grade,
  HadithId,
  Language,
  LocalisedText,
  Reference,
  REQUIRES_ATTRIBUTION,
  VerificationLevel,
} from "./domain.ts";
import { SourceId } from "./sources.ts";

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

/**
 * How long an answer should be.
 *
 * Separate from `mode`, which says what KIND of answer is wanted. A person who
 * wants the references can want them in two lines or in a page. Depth sets the
 * evidence budget, the search rounds and the output cap; see `agent.ts`.
 */
export const AnswerDepth = z.enum([
  /** A direct answer in a few sentences, then the references. The default. */
  "concise",
  /** A short answer first, then sections: the evidence, what it turns on,
   *  any difference of view. Reads more narrations and searches twice. */
  "detailed",
]);
export type AnswerDepth = z.infer<typeof AnswerDepth>;

/**
 * Which path the agent took, decided per question by the router.
 *
 * Not every message is a request for evidence. "Thanks" and "what can you do?"
 * used to be embedded, searched, judged and written by the largest model —
 * see `.claude/kb/decisions/adr-017-route-before-retrieving.md`.
 */
export const AnswerRoute = z.enum([
  /** Small talk or a question about Ilmi itself. No search. */
  "chat",
  /** Needs no religious evidence. No search, and labelled as unsourced. */
  "general",
  /** Needs evidence. Searched, judged, cited. */
  "evidence",
]);
export type AnswerRoute = z.infer<typeof AnswerRoute>;

export const AskRequest = z
  .object({
    question: z.string().min(1).max(4000),
    /**
     * Language to answer in. Quoted hadith text always uses the verified
     * translation; only the surrounding prose is generated in this language.
     *
     * **Optional, and usually omitted.** A channel that has no reason to know
     * better should leave it out and let the question settle it: someone who
     * writes in Urdu is asking to be answered in Urdu, and making them say so
     * in a picker is asking them to repeat themselves. Telegram sets it
     * because `/lang` is a standing preference a reader set on purpose.
     */
    language: Language.optional(),
    mode: AnswerMode.default("explain"),
    depth: AnswerDepth.default("concise"),
    /** Continues an existing thread. Absent starts a new one. */
    conversationId: z.string().uuid().optional(),
  })
  // Resolved here rather than in each channel so every caller gets the same
  // answer, and so everything downstream still receives a definite language
  // instead of having to decide for itself what `undefined` means.
  .transform((request) => ({
    ...request,
    language: request.language ?? detectLanguage(request.question),
  }));
export type AskRequest = z.infer<typeof AskRequest>;

/* ────────────────────────────────────────────────────────────────────────────
 * Response
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * A source used to support the answer.
 *
 * ┌─ Why this is a union ──────────────────────────────────────────────────┐
 * │ It was a flat object with a `hadithId`, which meant the 6,236 Verse    │
 * │ and 93,153 TafsirSection nodes in the graph HAD NO WAY TO REACH A      │
 * │ READER. The question that exposed it: "what should I be doing as a    │
 * │ qawwam with my wife" is a question about Qur'an 4:34 and its          │
 * │ commentary. The graph answers it in one query; the answer contract    │
 * │ could not carry the result.                                           │
 * │                                                                       │
 * │ Object → union is the expensive change and it is done here. ADDING a  │
 * │ variant later is cheap and additive, which is why there is no         │
 * │ `passage` variant for books yet: inventing a shape for a corpus       │
 * │ nobody has scoped would be guessing, and waiting costs nothing.       │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Every source is always listed by its reference, in view with the answer —
 * because an answer whose evidence is hidden is indistinguishable from an
 * answer without any. Where the list sits, and whether one text is open at a
 * time, is the channel's layout.
 *
 * See `.claude/kb/decisions/adr-007-citation-union.md`.
 */
const CitationBase = z.object({
  /** What this source contributed, e.g. "the forgetfulness exception".
   *  Lets a reader check the citation actually supports the claim. */
  usedFor: z.string(),
  /**
   * What kind of claim this source makes.
   *
   * Carried on the citation, not just on the graph node, because the renderer
   * and the prose both need it: a `interpretation` must be shown with its
   * attribution and must never be phrased as revelation. Duplicating it here
   * means a UI cannot get that wrong by forgetting to look it up.
   */
  rung: EpistemicRung,
  sourceSystem: SourceId,
});

export const HadithCitation = CitationBase.extend({
  kind: z.literal("hadith"),
  hadithId: HadithId,
  reference: Reference,
  collection: z.string(),
  /** The kitab, e.g. "The Book Of Fasting". The strongest topical signal. */
  chapterName: z.string().optional(),
  grade: Grade,
  /**
   * Whether `grade` is a judgement or an unset default.
   *
   * Required, not optional, and this is the point of the field. Upstream's
   * grade column defaults to `sahih` and nothing writes it after import, so
   * `gradeAssessed` is true for 1 of 12,367 nodes. Without this a reader is
   * shown a bare "sahih" — the strongest word in the vocabulary — on evidence
   * nobody graded. A renderer must say "grading not independently assessed"
   * when this is false.
   */
  gradeAssessed: z.boolean(),
  /** Who checked the *text*: a machine pipeline, or additionally a person. */
  verification: VerificationLevel,
  /** Verified translations. The model does not re-translate sacred text. */
  text: LocalisedText,
  isnadText: z.string().optional(),
  rung: z.literal("transmitted"),
});
export type HadithCitation = z.infer<typeof HadithCitation>;

export const VerseCitation = CitationBase.extend({
  kind: z.literal("verse"),
  verseKey: z.string(),
  surah: z.number().int().min(1).max(114),
  ayah: z.number().int().positive(),
  /** The Uthmani text. This is the verse — the translations are not. */
  textUthmani: z.string(),
  /** Renderings. `ar` is absent by construction: the Arabic is above, and a
   *  second Arabic field would invite a paraphrase to be stored as scripture. */
  translations: LocalisedText.omit({ ar: true }),
  rung: z.literal("revelation"),
});
export type VerseCitation = z.infer<typeof VerseCitation>;

export const TafsirCitation = CitationBase.extend({
  kind: z.literal("tafsir"),
  sectionId: z.string(),
  /** The verse being commented on, so a reader can see what it is about. */
  verseKey: z.string(),
  /**
   * Who wrote it. **Required** — this is the whole point of the variant.
   *
   * An unattributed interpretation is indistinguishable from a claim about
   * what Islam says, so the edition cannot be optional and cannot be omitted
   * by a renderer that finds it inconvenient.
   */
  edition: z.object({
    name: z.string().min(1),
    author: z.string().min(1).optional(),
    language: Language,
  }),
  sectionTitle: z.string().optional(),
  /** The quoted passage. Tafsir sections run long; an answer quotes a span. */
  excerpt: z.string().min(1),
  /**
   * How much human attention this passage has had.
   *
   * `imported` describes all 93,153 sections today — bulk-loaded, unreviewed.
   * It must reach the reader: it is the difference between "Ibn Kathir holds"
   * and "a source we have checked says".
   */
  reviewState: z.enum(["imported", "reviewed", "signed_off"]),
  rung: z.literal("interpretation"),
});
export type TafsirCitation = z.infer<typeof TafsirCitation>;

export const Citation = z.discriminatedUnion("kind", [
  HadithCitation,
  VerseCitation,
  TafsirCitation,
]);
export type Citation = z.infer<typeof Citation>;

/**
 * Must a renderer show an attribution alongside this citation?
 *
 * True for anything on the `interpretation` or `reasoned` rung. Exported so
 * the rule lives in one place rather than being re-derived per surface.
 */
export const citationNeedsAttribution = (c: Citation): boolean =>
  REQUIRES_ATTRIBUTION.has(c.rung);

/**
 * Must a renderer qualify the grading shown on this citation?
 *
 * True when a hadith carries a grade nobody assessed — which is currently
 * almost all of them.
 */
export const citationGradeIsUnassessed = (c: Citation): boolean =>
  c.kind === "hadith" && !c.gradeAssessed;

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

/**
 * What answering cost, in tokens the provider reported.
 *
 * On the response because the person who spent it is entitled to see it: a
 * daily allowance you cannot watch yourself spend is indistinguishable from
 * an arbitrary refusal when it runs out.
 *
 * Zero is a legitimate value — a fixture answer costs nothing, and a provider
 * that reports no usage leaves it at zero rather than having a number guessed
 * on its behalf.
 */
export const TokenUsage = z.object({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

/**
 * One step of the work the agent did for an answer: the live trail.
 *
 * Every field is filled from what the agent actually did — the route the
 * router chose and the reason it gave, the phrasings it searched, the
 * references that came back, the judge's verdict in its own words, the model
 * that really answered (including a fallback), whether the quotations checked
 * out. Nothing here is a canned "thinking…" line; a step that did not happen
 * is not shown. See `.claude/kb/decisions/adr-020-live-work-trail.md`.
 *
 * A step is sent twice while streaming — `running` when it starts, then
 * `done` or `failed` with the outcome — under the same `id`, so a client
 * upserts by id. The finished list is stored with the answer so the trail can
 * be reopened later exactly as it ran.
 *
 * Not chain-of-thought. A model's raw reasoning is not streamed: it can
 * recall a hadith from memory, and showing it would put unverified text in
 * front of a reader with Ilmi's name on it. The reasons shown are the short,
 * purpose-written ones the router and judge return as part of their output.
 */
export const AgentStepKind = z.enum([
  /** The router reading the message and choosing a path. */
  "route",
  /** One parallel round of searches over the library. */
  "search",
  /** A model-planned extra search for what the first round missed. */
  "expand",
  /** The judge reading the narrations against the question. */
  "judge",
  /** The writer producing the answer. */
  "write",
  /** Post-writing checks: quotations against the source text, citation markers. */
  "check",
]);
export type AgentStepKind = z.infer<typeof AgentStepKind>;

export const AgentStep = z.object({
  /** Stable within one answer, e.g. "route", "search-1". */
  id: z.string(),
  kind: AgentStepKind,
  state: z.enum(["running", "done", "failed"]),
  /** One line, in English, built from the step's real outcome. */
  title: z.string(),
  /** The specifics behind the title: phrasings, references, a reason. */
  detail: z.array(z.string()).default([]),
  /** The model that actually served this step, when it called one. */
  model: z.string().optional(),
  /** Milliseconds from the start of the answer. */
  startedMs: z.number().int().min(0),
  durationMs: z.number().int().min(0).optional(),
});
export type AgentStep = z.infer<typeof AgentStep>;

export const AskResponse = z.object({
  conversationId: z.string().uuid(),
  /** Prose in the requested language only. Other languages appear inside
   *  citations, where they are verified translations rather than generation. */
  answer: z.string(),
  language: Language,
  mode: AnswerMode,
  /** Defaulted so answers stored before the router existed still parse. */
  depth: AnswerDepth.default("concise"),
  route: AnswerRoute.default("evidence"),
  /**
   * Whether this answer was built from retrieved sources.
   *
   * False for `chat` and `general`, and for an `evidence` answer that found
   * nothing. Every channel renders this as the first thing a reader sees, so
   * an unsourced answer can never be mistaken for a sourced one.
   */
  grounded: z.boolean().default(true),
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
  /** What this answer cost. Summed across every model call it took, not just
   *  the generation one — see `createUsageMeter` in core. */
  usage: TokenUsage,
  /** What the agent did to produce this answer, in order. Defaulted so
   *  answers stored before the trail existed still parse. */
  trail: z.array(AgentStep).default([]),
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
  /** The title of the step now running. Kept for clients that predate
   *  `step`; a client that reads `step` can ignore it. */
  z.object({ type: z.literal("status"), stage: z.string() }),
  /** A step of the live trail, started or finished. Upsert by `step.id`. */
  z.object({ type: z.literal("step"), step: AgentStep }),
  z.object({ type: z.literal("citations"), citations: z.array(Citation) }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), response: AskResponse }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type AskStreamEvent = z.infer<typeof AskStreamEvent>;
