import { BookOpen, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { AnswerProse } from "./AnswerProse";
import { SourceCard } from "./SourceCard";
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
                  key={`${citation.hadithId}-${index}`}
                  className="rise"
                  style={{ animationDelay: `${index * 80}ms` }}
                  onMouseEnter={() => setActive(index + 1)}
                  onMouseLeave={() => setActive(null)}
                >
                  <SourceCard
                    index={index + 1}
                    citation={{
                      hadithId: String(citation.hadithId),
                      reference: String(citation.reference),
                      collection: citation.collection,
                      grade: "sahih",
                      text: citation.text,
                      narrator: "",
                      usedFor: citation.usedFor,
                    }}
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
