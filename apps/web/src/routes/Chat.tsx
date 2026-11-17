import { useCallback, useEffect, useRef, useState } from "react";
import { Library, LogOut, PanelLeft, Plus, Sun, Trash2 } from "lucide-react";
import { cn, Wordmark } from "@ilmi/ui";
import { api, getLibrary, type ConversationSummary } from "../lib/api";
import { useAuth } from "../lib/auth";
import { toggleTheme } from "../lib/theme";
import { useConversation } from "../lib/conversation";
import { Composer } from "../components/Composer";
import { MessageTurn } from "../components/MessageTurn";

/**
 * The reading surface.
 *
 * Three columns borrowed from the manuscript page rather than from chat apps:
 * navigation, the text, and the margin.
 */
export function Chat({ onOpenSources }: { onOpenSources: () => void }) {
  const { user, signOut } = useAuth();
  const { turns, conversationId, status, busy, send, stop, reset, load } = useConversation();
  const [navOpen, setNavOpen] = useState(true);
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  const bottom = useRef<HTMLDivElement>(null);
  const [holdings, setHoldings] = useState<{ hadith: number; collections: number } | null>(null);

  // The grounding line states a real number or no number at all. A hardcoded
  // figure would be a claim about the corpus that the corpus never made, and
  // it would go stale the first time a book is ingested.
  useEffect(() => {
    getLibrary()
      .then((l) => setHoldings({ hadith: l.totals.enriched, collections: l.totals.collections }))
      .catch(() => {});
  }, []);

  const refresh = useCallback(() => {
    api
      .conversations()
      .then(({ conversations }) => setHistory(conversations))
      // History is a convenience. If it fails the user can still ask, so this
      // stays silent rather than blocking the screen behind an error.
      .catch(() => {});
  }, []);

  useEffect(refresh, [refresh]);

  // Reload the list once an answer completes, so a new conversation appears
  // with the question as its title.
  useEffect(() => {
    if (!busy && conversationId) refresh();
  }, [busy, conversationId, refresh]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: turns.length > 1 ? "smooth" : "auto" });
  }, [turns.length]);

  return (
    <div className="flex h-dvh flex-col bg-ground text-ink">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-surface px-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setNavOpen((open) => !open)}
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
            onClick={() => toggleTheme()}
            aria-label="Toggle theme"
            className="grid size-8 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <Sun className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            title={user?.email}
            aria-label="Sign out"
            className="grid size-8 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <LogOut className="size-4" aria-hidden />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {navOpen && (
          <nav className="hidden w-64 shrink-0 flex-col border-e border-line bg-surface md:flex">
            <div className="p-3">
              <button
                type="button"
                onClick={reset}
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
              {history.length === 0 ? (
                <p className="px-2 text-xs text-ink-faint">Nothing yet.</p>
              ) : (
                <ul className="space-y-px">
                  {history.map((item) => (
                    <li key={item.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => void load(item.id)}
                        className={cn(
                          "w-full truncate rounded px-2 py-1.5 pe-7 text-start text-[0.8125rem] transition-colors",
                          item.id === conversationId
                            ? "bg-raised text-ink"
                            : "text-ink-muted hover:bg-raised/60 hover:text-ink",
                        )}
                      >
                        {item.title ?? "Untitled"}
                      </button>
                      <button
                        type="button"
                        aria-label="Delete conversation"
                        onClick={async () => {
                          await api.deleteConversation(item.id).catch(() => {});
                          if (item.id === conversationId) reset();
                          refresh();
                        }}
                        className="absolute end-1 top-1.5 hidden rounded p-1 text-ink-faint hover:text-rubric group-hover:block"
                      >
                        <Trash2 className="size-3" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </nav>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="reading-ground min-h-0 flex-1 overflow-y-auto">
            {turns.length === 0 ? <Empty /> : turns.map((turn) => <MessageTurn key={turn.id} turn={turn} />)}

            {status && (
              <p className="mx-auto max-w-[92rem] px-6 pb-6 font-mono text-[0.6875rem] tracking-widest text-accent uppercase">
                {status}…
              </p>
            )}
            <div ref={bottom} />
          </main>

          <GroundingStrip holdings={holdings} onOpenSources={onOpenSources} />

          <Composer busy={busy} onSend={send} onStop={stop} />
        </div>
      </div>
    </div>
  );
}

/**
 * The opening state.
 *
 * Suggestions rather than a blank page, because the hardest part of using this
 * is knowing what it can be asked. Each one is chosen to show a different
 * capability: a situational question, a topical one, and a direct lookup.
 */
function Empty() {
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-6 py-16">
      <p className="font-mono text-[0.6875rem] tracking-widest text-accent uppercase">Ask</p>
      <h1 className="mt-4 font-reading text-3xl leading-tight text-balance text-ink">
        What would you like to understand?
      </h1>
      <p className="mt-4 max-w-[52ch] text-ink-muted">
        Every answer is built from authenticated narrations and cites each one. Ask in English,
        Urdu or Arabic.
      </p>

      <ul className="mt-10 space-y-2">
        {[
          "I ate something by mistake while fasting — did my fast break?",
          "What do the narrations say about keeping a promise?",
          "Sahih Bukhari 6708",
        ].map((example) => (
          <li
            key={example}
            className="rounded border border-line bg-surface px-4 py-3 text-sm text-ink-muted"
          >
            {example}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What the answers rest on, stated on every screen.
 *
 * Placed above the composer rather than in the empty state, so it is still
 * there while a reader is looking at an answer — which is the moment the
 * question "where did this come from?" actually occurs to them. The count is
 * of ENRICHED narrations, not ingested ones: a narration without embeddings
 * cannot be retrieved, so counting it here would overstate what any given
 * answer could have drawn on.
 */
function GroundingStrip({
  holdings,
  onOpenSources,
}: {
  holdings: { hadith: number; collections: number } | null;
  onOpenSources: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-2">
      <p className="text-xs text-ink-faint">
        {holdings && holdings.hadith > 0 ? (
          <>
            Answers are drawn only from{" "}
            <span className="text-ink-muted">{holdings.hadith.toLocaleString()} ahadith</span> across{" "}
            {holdings.collections === 1 ? "one collection" : `${holdings.collections} collections`},
            and cite each one.
          </>
        ) : (
          <>Answers are drawn only from the narrations in this library, and cite each one.</>
        )}
      </p>

      <button
        type="button"
        onClick={onOpenSources}
        className="flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[0.625rem] tracking-widest text-accent uppercase transition-colors hover:bg-accent-wash"
      >
        <Library className="size-3.5" aria-hidden />
        Explore sources
      </button>
    </div>
  );
}
