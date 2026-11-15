import { BookOpen, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { Citation } from "@ilmi/contracts";
import { AnswerProse } from "./AnswerProse";
import { SourceCard, type CardCitation } from "./SourceCard";
import { TraversalTrace } from "./TraversalTrace";
import type { Turn } from "../lib/conversation";

/**
 * One exchange: the question, the answer, and the evidence in the margin.
 *
 * The evidence column is not an appendix — it is what the answer is made of,
 * so it sits alongside rather than beneath. Below `xl` it folds under the
 * prose instead of hiding in a drawer, because evidence behind a panel is
 * evidence nobody reads.
 */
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

export function MessageTurn({ turn }: { turn: Turn }) {
  const [active, setActive] = useState<number | null>(null);

  return (
    <div className="mx-auto grid w-full max-w-[92rem] grid-cols-1 gap-x-12 px-6 py-10 xl:grid-cols-[minmax(0,1fr)_var(--rail-width)]">
      <article className="min-w-0 max-w-[var(--measure)]">
        <header>
          <p className="font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
            Question
          </p>
          <h2 className="mt-3 font-reading text-2xl leading-snug text-balance text-ink">
            {turn.question}
          </h2>
        </header>

        <div className="my-8 flex items-center gap-3">
          <span className="h-px flex-1 bg-line" />
          <span className="flex items-center gap-2 font-mono text-[0.6875rem] tracking-widest text-accent uppercase">
            <BookOpen className="size-3" aria-hidden />
            {turn.citations.length > 0
              ? `${turn.citations.length} verified source${turn.citations.length === 1 ? "" : "s"}`
              : turn.streaming
                ? "Searching"
                : "No sources"}
          </span>
          <span className="h-px flex-1 bg-line" />
        </div>

        {turn.error ? (
          <p className="flex items-start gap-2 rounded border border-rubric/40 bg-rubric-wash px-4 py-3 text-sm text-rubric">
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
            {!turn.streaming && turn.sufficiency === "none" && (
              <p className="mt-6 rounded border border-line bg-surface px-4 py-3 text-sm text-ink-muted">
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
            <p className="mb-4 font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
              Evidence
            </p>
            <div className="space-y-3 ps-3">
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
