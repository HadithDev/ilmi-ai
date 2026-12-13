import { useCallback, useEffect, useRef, useState } from "react";
import { LogOut, Moon, PanelLeft, Plus, Sun, Trash2 } from "lucide-react";
import { cn, Wordmark } from "@ilmi/ui";
import { api, getLibrary, type ConversationSummary } from "../lib/api";
import { useAuth } from "../lib/auth";
import { resolvedTheme, toggleTheme, type Theme } from "../lib/theme";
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
  const [theme, setTheme] = useState<Theme>(() => resolvedTheme());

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
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line px-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setNavOpen((open) => !open)}
            aria-label={navOpen ? "Hide conversations" : "Show conversations"}
            className="grid size-11 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink sm:size-8"
          >
            <PanelLeft className="size-4" aria-hidden />
          </button>
          <Wordmark />
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTheme(toggleTheme())}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="grid size-11 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink sm:size-8"
          >
            {/* The icon names the destination, not the current state — a sun
                while you are in the dark is an offer, which is how every
                toggle a reader has used before behaves. */}
            {theme === "dark" ? (
              <Sun className="size-4" aria-hidden />
            ) : (
              <Moon className="size-4" aria-hidden />
            )}
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            title={user?.email}
            aria-label="Sign out"
            className="grid size-11 place-items-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink sm:size-8"
          >
            <LogOut className="size-4" aria-hidden />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {navOpen && (
          <nav className="hidden w-64 shrink-0 flex-col border-e border-line md:flex">
            <div className="p-3">
              <button
                type="button"
                onClick={reset}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm",
                  "text-ink-muted transition-colors hover:bg-raised hover:text-ink",
                )}
              >
                <Plus className="size-3.5" aria-hidden />
                New question
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              <p className="label px-2 pt-2 pb-2">Recent</p>
              {history.length === 0 ? (
                <p className="label px-2">Nothing yet.</p>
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
                            ? "bg-raised font-medium text-ink"
                            : "text-ink-muted hover:bg-raised hover:text-ink",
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
            {turns.length === 0 ? (
              <Empty onAsk={(question) => send(question, "en", "explain", "concise")} />
            ) : (
              turns.map((turn) => <MessageTurn key={turn.id} turn={turn} />)
            )}

            {/* Only until the first step of the trail arrives; after that the
                trail inside the turn shows what is running. */}
            {status && (turns[turns.length - 1]?.trail.length ?? 0) === 0 && (
              <p className="label mx-auto max-w-[92rem] px-6 pb-6">{status}…</p>
            )}
            <div ref={bottom} />
          </main>

          <Composer
            busy={busy}
            onSend={send}
            onStop={stop}
            holdings={holdings}
            onOpenSources={onOpenSources}
          />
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
 *
 * They are buttons that ask. They were styled as cards and did nothing when
 * clicked — a control that looks interactive and is not is worse than no
 * control, because the reader concludes the product is broken rather than that
 * the row was decorative. They send at the composer's own defaults (English,
 * Explain), so what happens matches what the controls below say will happen.
 */
function Empty({ onAsk }: { onAsk: (question: string) => void }) {
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-6 py-16">
      <h1 className="font-reading text-3xl leading-tight text-balance text-ink">
        What would you like to understand?
      </h1>
      <p className="mt-4 max-w-[52ch] text-ink-muted">
        Every answer is built from authenticated narrations and cites each one. Ask in English,
        Urdu or Arabic.
      </p>

      <ul className="mt-10 space-y-1">
        {[
          "I ate something by mistake while fasting — did my fast break?",
          "What do the narrations say about keeping a promise?",
          "Sahih Bukhari 6708",
        ].map((example) => (
          <li key={example}>
            <button
              type="button"
              onClick={() => onAsk(example)}
              className={cn(
                "w-full rounded-lg px-4 py-3 text-start text-sm text-ink-muted",
                "transition-colors hover:bg-raised hover:text-ink",
              )}
            >
              {example}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
