import { useState } from "react";
import { BookOpen, PanelLeft, Plus, Sun } from "lucide-react";
import { cn } from "@ilmi/ui";
import { RECENT, TURN } from "./lib/mock";
import { Wordmark } from "@ilmi/ui";
import { AnswerProse } from "./components/AnswerProse";
import { SourceCard } from "./components/SourceCard";
import { TraversalTrace } from "./components/TraversalTrace";
import { Composer } from "./components/Composer";

/**
 * The reading surface.
 *
 * Three columns, borrowed from the manuscript page rather than from chat apps:
 * navigation, the text, and the margin. The evidence gets a column of its own
 * because in this product it is not an appendix to the answer — it is what the
 * answer is made of.
 *
 * Below `xl` the margin folds beneath the prose rather than disappearing into
 * a drawer. Evidence you have to open a panel to see is evidence nobody reads.
 */
export function App() {
  const [activeCitation, setActiveCitation] = useState<number | null>(null);
  const [navOpen, setNavOpen] = useState(true);

  return (
    <div className="flex h-dvh flex-col bg-ground text-ink">
      <TopBar navOpen={navOpen} onToggleNav={() => setNavOpen((open) => !open)} />

      <div className="flex min-h-0 flex-1">
        {navOpen && <SideNav />}

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="reading-ground min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto grid w-full max-w-[92rem] grid-cols-1 gap-x-12 px-6 py-10 xl:grid-cols-[minmax(0,1fr)_var(--rail-width)]">
              {/* ── The text ────────────────────────────────────────────── */}
              <article className="min-w-0 max-w-[var(--measure)]">
                <header className="rise">
                  <p className="font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
                    Question
                  </p>
                  <h1 className="mt-3 font-reading text-2xl leading-snug text-balance text-ink">
                    {TURN.question}
                  </h1>
                </header>

                <div className="my-8 flex items-center gap-3">
                  <span className="h-px flex-1 bg-line" />
                  <span className="flex items-center gap-2 font-mono text-[0.6875rem] tracking-widest text-accent uppercase">
                    <BookOpen className="size-3" aria-hidden />
                    {TURN.citations.length} verified sources
                  </span>
                  <span className="h-px flex-1 bg-line" />
                </div>

                <div className="rise" style={{ animationDelay: "120ms" }}>
                  <AnswerProse
                    text={TURN.answer}
                    activeCitation={activeCitation}
                    onCitationHover={setActiveCitation}
                  />
                  <TraversalTrace traversal={TURN.traversal} />
                </div>
              </article>

              {/* ── The margin ──────────────────────────────────────────── */}
              <aside className="mt-12 min-w-0 xl:mt-0">
                <div className="xl:sticky xl:top-10">
                  <p className="mb-4 font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase">
                    Evidence
                  </p>
                  <div className="space-y-3 ps-3">
                    {TURN.citations.map((citation, index) => (
                      <div
                        key={citation.hadithId}
                        className="rise"
                        style={{ animationDelay: `${200 + index * 90}ms` }}
                        onMouseEnter={() => setActiveCitation(index + 1)}
                        onMouseLeave={() => setActiveCitation(null)}
                      >
                        <SourceCard
                          index={index + 1}
                          citation={citation}
                          active={activeCitation === index + 1}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </aside>
            </div>
          </main>

          <Composer />
        </div>
      </div>
    </div>
  );
}

function TopBar({ navOpen, onToggleNav }: { navOpen: boolean; onToggleNav: () => void }) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-surface px-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleNav}
          aria-label={navOpen ? "Hide conversations" : "Show conversations"}
          className="grid size-8 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink"
        >
          <PanelLeft className="size-4" aria-hidden />
        </button>
        <Wordmark />
      </div>

      <div className="flex items-center gap-1">
        <span className="me-2 hidden font-mono text-[0.6875rem] tracking-wider text-ink-faint sm:block">
          sahih only
        </span>
        <button
          type="button"
          aria-label="Switch to light theme"
          onClick={() => {
            const root = document.documentElement;
            root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
          }}
          className="grid size-8 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink"
        >
          <Sun className="size-4" aria-hidden />
        </button>
      </div>
    </header>
  );
}

function SideNav() {
  return (
    <nav className="hidden w-64 shrink-0 flex-col border-e border-line bg-surface md:flex">
      <div className="p-3">
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2 rounded border border-line bg-inset px-3 py-2",
            "text-sm text-ink-muted transition-colors hover:border-accent/40 hover:text-ink",
          )}
        >
          <Plus className="size-3.5" aria-hidden />
          New question
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <p className="px-2 pt-3 pb-2 font-mono text-[0.625rem] tracking-widest text-ink-faint uppercase">
          Recent
        </p>
        <ul className="space-y-px">
          {RECENT.map((title, index) => (
            <li key={title}>
              <button
                type="button"
                className={cn(
                  "w-full truncate rounded px-2 py-1.5 text-start text-[0.8125rem] transition-colors",
                  index === 0
                    ? "bg-raised text-ink"
                    : "text-ink-muted hover:bg-raised/60 hover:text-ink",
                )}
              >
                {title}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
