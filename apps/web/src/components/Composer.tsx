import { useState } from "react";
import { ArrowUp } from "lucide-react";
import { cn } from "@ilmi/ui";

const MODES = [
  { id: "cite", label: "Cite", hint: "The ahadith and their references" },
  { id: "explain", label: "Explain", hint: "What the evidence collectively says" },
  { id: "context", label: "Context", hint: "Full religious context for a situation" },
] as const;

const LANGUAGES = [
  { id: "en", label: "EN" },
  { id: "ur", label: "اردو" },
  { id: "ar", label: "عربي" },
] as const;

/**
 * The question input.
 *
 * Answer mode is a first-class control rather than a setting buried in a menu,
 * because it genuinely changes what the system does — `context` decomposes the
 * question and traverses further than `cite` does. Putting it next to the
 * input is honest about that.
 */
export function Composer() {
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("explain");
  const [language, setLanguage] = useState<(typeof LANGUAGES)[number]["id"]>("en");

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
                option.id === "en" ? "font-mono tracking-wider" : "",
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
            placeholder="Ask about a ruling, a situation, or a specific narration…"
            dir={language === "en" ? "ltr" : "rtl"}
            className={cn(
              "max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2",
              "text-ink placeholder:text-ink-faint focus:outline-none",
              language === "ur" && "font-[var(--font-urdu)] leading-[2.2]",
              language === "ar" && "font-[var(--font-arabic)] text-lg",
            )}
          />
          <button
            type="button"
            disabled={value.trim().length === 0}
            aria-label="Send question"
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-md transition-colors",
              value.trim()
                ? "bg-accent text-ground hover:bg-accent-bright"
                : "bg-raised text-ink-faint",
            )}
          >
            <ArrowUp className="size-4" aria-hidden />
          </button>
        </div>

        {/* Product rule, not a legal footer. Present on every surface. */}
        <p className="mt-2.5 text-center text-[0.6875rem] text-ink-faint">
          Answers give religious context from verified ahadith — not a fatwa.
          Consult a qualified scholar for a binding ruling.
        </p>
      </div>
    </div>
  );
}
