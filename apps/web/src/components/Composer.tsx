import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, Square } from "lucide-react";
import { cn } from "@ilmi/ui";
import type { AnswerDepth, AnswerMode, Language } from "@ilmi/contracts";

const DEPTHS: Array<{ id: AnswerDepth; label: string; hint: string }> = [
  { id: "concise", label: "Concise", hint: "A direct answer in a few sentences" },
  { id: "detailed", label: "Detailed", hint: "Reads more narrations and lays out the evidence in sections" },
];

const MODES: Array<{ id: AnswerMode; label: string; hint: string }> = [
  { id: "cite", label: "Cite", hint: "The ahadith and their references" },
  { id: "explain", label: "Explain", hint: "What the evidence collectively says" },
  { id: "context", label: "Context", hint: "Full religious context for a situation" },
];

/**
 * `short` is what fits at 390.
 *
 * The native names are the right label and they are what a reader of that
 * language looks for — but seven controls and a send button do not fit across
 * 390px, and the row wrapped `عربي` onto a ragged line of its own. Below `sm`
 * the codes stand in; from `sm` up the names return.
 */
const LANGUAGES: Array<{ id: Language; label: string; short: string }> = [
  { id: "en", label: "English", short: "EN" },
  { id: "ur", label: "اردو", short: "UR" },
  { id: "ar", label: "عربي", short: "AR" },
];

/**
 * A control that reads as chosen or not chosen.
 *
 * Both rows of controls were bordered, uppercase, wide-tracked mono chips —
 * six shouting boxes above an empty input, which made the quietest moment in
 * the product its loudest screen. Selection is now weight and ink: the chosen
 * one is the page's ink at medium weight, the rest sit back. No border, no
 * tint, no colour. This is the skill's rule that emphasis comes from
 * typography, not from a highlight.
 */
function Choice({
  selected,
  onClick,
  title,
  className,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  title?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...(title ? { title } : {})}
      aria-pressed={selected}
      className={cn(
        "rounded px-1.5 py-1.5 text-xs transition-colors sm:px-2",
        selected ? "font-medium text-ink" : "text-ink-faint hover:text-ink-muted",
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The question input.
 *
 * Answer mode is a first-class control rather than a buried setting, because
 * it genuinely changes what the system does — `context` decomposes the
 * question and traverses further than `cite`. Putting it beside the input is
 * honest about that.
 *
 * The grounding line and the fatwa disclaimer share one footer row here. They
 * used to be two separate full-width bars stacked above this one, so the
 * bottom of every screen was three horizontal rules deep before the reader
 * reached anything they could act on.
 */
export function Composer({
  busy,
  onSend,
  onStop,
  holdings,
  onOpenSources,
}: {
  busy: boolean;
  onSend: (question: string, language: Language, mode: AnswerMode, depth: AnswerDepth) => void;
  onStop: () => void;
  holdings: { hadith: number; collections: number } | null;
  onOpenSources: () => void;
}) {
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<AnswerMode>("explain");
  const [depth, setDepth] = useState<AnswerDepth>("concise");
  const [language, setLanguage] = useState<Language>("en");
  const input = useRef<HTMLTextAreaElement>(null);

  /**
   * Grow with the question.
   *
   * A `rows={1}` textarea never resizes itself, so every question — and this
   * component's own comment says they are often a paragraph describing a
   * situation — was typed into a 44px slot that scrolled away the first line.
   * At 390 it clipped the placeholder before anyone had typed anything.
   * Height is reset to `auto` first so the box shrinks again on delete.
   */
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, language]);

  const canSend = value.trim().length > 0 && !busy;

  function submit() {
    if (!canSend) return;
    onSend(value.trim(), language, mode, depth);
    setValue("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter breaks the line. Questions here are often a
    // paragraph describing a situation, so the newline has to stay reachable.
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div className="shrink-0 border-t border-line bg-ground">
      <div className="mx-auto w-full max-w-3xl px-6 py-4">
        <div
          className={cn(
            "rounded-xl border border-line bg-surface p-2 transition-colors",
            // The textarea suppresses its own outline — an outline drawn
            // inside the frame reads as a second border a pixel in from the
            // first. The frame carries focus for it, so a keyboard user still
            // sees where they are. Malachite here is reserved role 1 (focus).
            "focus-within:border-accent focus-within:ring-1 focus-within:ring-accent",
          )}
        >
          <textarea
            ref={input}
            rows={1}
            aria-label="Your question"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about a ruling or a narration…"
            // Direction follows the chosen language so an Urdu question types
            // right-to-left as it is written, not after it is submitted.
            dir={language === "en" ? "ltr" : "rtl"}
            className={cn(
              "max-h-40 min-h-[2.75rem] w-full resize-none overflow-y-auto bg-transparent px-2 py-2",
              "text-ink placeholder:text-ink-faint focus:outline-none",
              language === "ur" && "leading-[2.2] [font-family:var(--font-urdu)]",
              language === "ar" && "text-lg [font-family:var(--font-arabic)]",
            )}
          />

          {/* Controls sit inside the input frame, as they do on every current
              answer engine: the whole box is one object to act on, rather than
              a row of chips hovering above an unrelated field. */}
          <div className="flex items-center justify-between gap-2 ps-1 pt-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {MODES.map((option) => (
                <Choice
                  key={option.id}
                  selected={mode === option.id}
                  onClick={() => setMode(option.id)}
                  title={option.hint}
                >
                  {option.label}
                </Choice>
              ))}

              <span aria-hidden className="mx-1 h-3 w-px bg-line sm:mx-1.5" />

              {DEPTHS.map((option) => (
                <Choice
                  key={option.id}
                  selected={depth === option.id}
                  onClick={() => setDepth(option.id)}
                  title={option.hint}
                >
                  {option.label}
                </Choice>
              ))}

              <span aria-hidden className="mx-1 h-3 w-px bg-line sm:mx-1.5" />

              {LANGUAGES.map((option) => (
                <Choice
                  key={option.id}
                  selected={language === option.id}
                  onClick={() => setLanguage(option.id)}
                >
                  <span className="sm:hidden">{option.short}</span>
                  <span
                    className={cn(
                      "hidden sm:inline",
                      option.id === "ur" && "[font-family:var(--font-urdu)]",
                    )}
                  >
                    {option.label}
                  </span>
                </Choice>
              ))}
            </div>

            {busy ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop answering"
                className="grid size-9 shrink-0 place-items-center rounded-lg bg-raised text-ink-muted transition-colors hover:text-ink"
              >
                <Square className="size-3.5 fill-current" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="Send question"
                className={cn(
                  "grid size-9 shrink-0 place-items-center rounded-lg transition-colors",
                  canSend
                    ? "bg-accent text-surface hover:bg-accent-bright"
                    : "bg-raised text-ink-faint",
                )}
              >
                <ArrowUp className="size-4" aria-hidden />
              </button>
            )}
          </div>
        </div>

        {/* One footer row: the product rule, and what the answers rest on.
            The count is of ENRICHED narrations, not ingested ones — a
            narration without embeddings cannot be retrieved, so counting it
            here would overstate what any given answer could have drawn on. */}
        <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className="label">
            Religious context from verified ahadith — not a fatwa. Consult a qualified scholar for
            a binding ruling.
          </p>
          <button type="button" onClick={onOpenSources} className="link label shrink-0 py-1">
            {holdings && holdings.hadith > 0
              ? `${holdings.hadith.toLocaleString()} ahadith · ${
                  holdings.collections === 1 ? "1 collection" : `${holdings.collections} collections`
                }`
              : "Explore sources"}
          </button>
        </div>
      </div>
    </div>
  );
}
