import { cn } from "../lib/cn.ts";

type Script = "ar" | "ur" | "en";

const SCRIPT_CLASS: Record<Script, string> = {
  ar: "scripture-ar",
  ur: "scripture-ur",
  en: "scripture-en",
};

/**
 * Quoted hadith text.
 *
 * The one element in the interface with warmth, size and weight. Everything
 * around it is deliberately cool and quiet so that this reads as the source
 * and the surrounding prose reads as commentary — the matn and its gloss.
 *
 * The classes carrying script, direction and bidi isolation live in
 * `tokens.css` rather than here, because the website needs them too and the
 * rules are typographic facts about the scripts, not component styling.
 */
export function ScriptureBlock({
  script,
  children,
  className,
}: {
  script: Script;
  children: string;
  className?: string;
}) {
  return (
    <p lang={script} className={cn(SCRIPT_CLASS[script], "m-0 text-balance", className)}>
      {children}
    </p>
  );
}
