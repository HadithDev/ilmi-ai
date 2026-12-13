import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { Citation } from "@ilmi/contracts";
import { AnswerProse } from "./AnswerProse";
import { SourceCard, type CardCitation } from "./SourceCard";
import { TraversalTrace } from "./TraversalTrace";
import { WorkTrail } from "./WorkTrail";
import type { Turn } from "../lib/conversation";

/** Stable key per citation, whatever kind it is. */
function citationKey(citation: Citation): string {
  switch (citation.kind) {
    case "hadith":
      return String(citation.hadithId);
    case "verse":
      return citation.verseKey;
    case "tafsir":
      return citation.sectionId;
  }
}

/**
 * Contract citation → what a card renders.
 *
 * A switch rather than a spread, deliberately. The previous version read
 * `grade: "sahih"` as a hard-coded literal — it printed the strongest word in
 * the vocabulary on every card regardless of what the citation said, which is
 * exactly the failure the contract now makes impossible to express. Carrying
 * `gradeAssessed` through means the card can qualify it instead.
 */
function toCard(citation: Citation): CardCitation {
  switch (citation.kind) {
    case "hadith":
      return {
        kind: "hadith",
        id: String(citation.hadithId),
        reference: String(citation.reference),
        collection: citation.collection,
        ...(citation.chapterName ? { chapterName: citation.chapterName } : {}),
        grade: citation.grade,
        gradeAssessed: citation.gradeAssessed,
        verification: citation.verification,
        text: citation.text,
        usedFor: citation.usedFor,
      };
    case "verse":
      return {
        kind: "verse",
        id: citation.verseKey,
        reference: `Qur'an ${citation.verseKey}`,
        textUthmani: citation.textUthmani,
        text: citation.translations,
        usedFor: citation.usedFor,
      };
    case "tafsir":
      return {
        kind: "tafsir",
        id: citation.sectionId,
        reference: `on ${citation.verseKey}`,
        edition: citation.edition.name,
        ...(citation.edition.author ? { author: citation.edition.author } : {}),
        excerpt: citation.excerpt,
        reviewState: citation.reviewState,
        usedFor: citation.usedFor,
      };
  }
}

/**
 * One exchange: the question, the answer, and the evidence in the margin.
 *
 * The evidence column is not an appendix — it is what the answer is made of,
 * so it sits alongside rather than beneath. Below `xl` it folds under the
 * prose instead of hiding in a drawer, because evidence behind a panel is
 * evidence nobody reads.
 *
 * ── What changed ───────────────────────────────────────────────────────────
 * The question carried a "QUESTION" eyebrow above it and the source count sat
 * in a label flanked by two horizontal rules. Both were labelling things that
 * label themselves: a large serif line at the top of a turn is a question, and
 * a count does not need to be centred between rules to be read. Removing them
 * takes two full-width devices out of every turn.
 */
export function MessageTurn({ turn }: { turn: Turn }) {
  const [active, setActive] = useState<number | null>(null);

  // Where the answer came from, always stated: an unsourced answer must never
  // be mistaken for a sourced one by the absence of cards. See adr-017.
  const sourceLine =
    turn.citations.length > 0
      ? `Answered from ${turn.citations.length} verified source${turn.citations.length === 1 ? "" : "s"}`
      : turn.streaming
        ? "Reading the question"
        : turn.route === "general"
          ? "General answer, not from Ilmi's verified sources"
          : turn.route === "chat"
            ? "About Ilmi"
            : "No sources";

  return (
    <div className="mx-auto grid w-full max-w-[92rem] grid-cols-1 gap-x-12 px-6 py-10 xl:grid-cols-[minmax(0,1fr)_var(--rail-width)]">
      <article className="min-w-0 max-w-[var(--measure)]">
        <h2 className="font-reading text-2xl leading-snug text-balance text-ink">
          {turn.question}
        </h2>

        <p className="label mt-3 mb-7">{sourceLine}</p>

        <WorkTrail trail={turn.trail} live={turn.streaming} />

        {turn.error ? (
          <p className="flex items-start gap-2 rounded-lg bg-rubric-wash px-4 py-3 text-sm text-rubric">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {turn.error}
          </p>
        ) : (
          <>
            <AnswerProse
              text={turn.answer}
              activeCitation={active}
              onCitationHover={setActive}
              streaming={turn.streaming}
            />

            {/* The honest outcome, designed rather than tucked away. If
                refusing looks like failure and answering looks like success,
                the system is under quiet pressure to answer. */}
            {!turn.streaming && turn.sufficiency === "none" && (turn.route ?? "evidence") === "evidence" && (
              <p className="mt-6 rounded-lg bg-raised px-4 py-3 text-sm text-ink-muted">
                The verified corpus does not cover this question. Nothing was cited because nothing
                relevant was found — not because the answer is uncertain.
              </p>
            )}

            {turn.traversal.length > 0 && <TraversalTrace traversal={turn.traversal} />}
          </>
        )}
      </article>

      <aside className="mt-12 min-w-0 xl:mt-0">
        {turn.citations.length > 0 && (
          <div className="xl:sticky xl:top-6">
            <p className="label mb-3">Evidence</p>
            <div className="space-y-3">
              {turn.citations.map((citation, index) => (
                <div
                  key={`${citationKey(citation)}-${index}`}
                  className="rise"
                  style={{ animationDelay: `${index * 80}ms` }}
                  onMouseEnter={() => setActive(index + 1)}
                  onMouseLeave={() => setActive(null)}
                >
                  <SourceCard
                    index={index + 1}
                    citation={toCard(citation)}
                    active={active === index + 1}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
