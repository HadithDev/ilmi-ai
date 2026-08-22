import { useState, type KeyboardEvent } from "react";
import { ArrowUp, Square } from "lucide-react";
import { cn } from "@ilmi/ui";
import type { AnswerMode, Language } from "@ilmi/contracts";

const MODES: Array<{ id: AnswerMode; label: string; hint: string }> = [
  { id: "cite", label: "Cite", hint: "The ahadith and their references" },
  { id: "explain", label: "Explain", hint: "What the evidence collectively says" },
  { id: "context", label: "Context", hint: "Full religious context for a situation" },
];

const LANGUAGES: Array<{ id: Language; label: string }> = [
  { id: "en", label: "EN" },
  { id: "ur", label: "اردو" },
  { id: "ar", label: "عربي" },
];

/**
 * The question input.
 *
 * Answer mode is a first-class control rather than a buried setting, because
 * it genuinely changes what the system does — `context` decomposes the
 * question and traverses further than `cite`. Putting it beside the input is
 * honest about that.
 */
export function Composer({
  busy,
  onSend,
  onStop,
}: {
  busy: boolean;
  onSend: (question: string, language: Language, mode: AnswerMode) => void;
  onStop: () => void;
}) {
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<AnswerMode>("explain");
  const [language, setLanguage] = useState<Language>("en");

  const canSend = value.trim().length > 0 && !busy;

  function submit() {
    if (!canSend) return;
    onSend(value.trim(), language, mode);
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
    <div className="border-t border-line bg-surface/80 backdrop-blur-sm">
      <div className="mx-auto w-full max-w-3xl px-6 py-4">
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {MODES.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setMode(option.id)}
              title={option.hint}
              aria-pressed={mode === option.id}
              className={cn(
                "rounded-sm border px-2.5 py-1 font-mono text-[0.6875rem] tracking-wider uppercase transition-colors",
                mode === option.id
                  ? "border-accent/50 bg-accent-wash text-accent"
                  : "border-transparent text-ink-faint hover:border-line-strong hover:text-ink-muted",
              )}
            >
              {option.label}
            </button>
          ))}

          <span aria-hidden className="mx-1 h-3.5 w-px bg-line" />

          {LANGUAGES.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setLanguage(option.id)}
              aria-pressed={language === option.id}
              className={cn(
                "rounded-sm px-2 py-1 text-[0.6875rem] transition-colors",
                option.id === "en" && "font-mono tracking-wider",
                language === option.id
                  ? "bg-raised text-ink"
                  : "text-ink-faint hover:text-ink-muted",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div
          className={cn(
            "flex items-end gap-2 rounded-lg border border-line bg-inset p-2",
            "transition-colors focus-within:border-accent/50",
          )}
        >
          <textarea
            rows={1}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about a ruling, a situation, or a specific narration…"
            // Direction follows the chosen language so an Urdu question types
            // right-to-left as it is written, not after it is submitted.
            dir={language === "en" ? "ltr" : "rtl"}
            className={cn(
              "max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2",
              "text-ink placeholder:text-ink-faint focus:outline-none",
              language === "ur" && "leading-[2.2] [font-family:var(--font-urdu)]",
              language === "ar" && "text-lg [font-family:var(--font-arabic)]",
            )}
          />

          {busy ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop answering"
              className="grid size-9 shrink-0 place-items-center rounded-md bg-raised text-ink-muted transition-colors hover:text-ink"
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
                "grid size-9 shrink-0 place-items-center rounded-md transition-colors",
                canSend ? "bg-accent text-ground hover:bg-accent-bright" : "bg-raised text-ink-faint",
              )}
            >
              <ArrowUp className="size-4" aria-hidden />
            </button>
          )}
        </div>

        {/* Product rule, not a legal footer. Present on every surface. */}
        <p className="mt-2.5 text-center text-[0.6875rem] text-ink-faint">
          Answers give religious context from verified ahadith — not a fatwa. Consult a qualified
          scholar for a binding ruling.
        </p>
      </div>
    </div>
  );
}
