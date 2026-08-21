import { Fragment } from "react";
import { cn } from "@ilmi/ui";

/**
 * The generated answer.
 *
 * Set in a reading serif, in cool ink — visibly *not* scripture. A reader
 * should be able to tell what the machine wrote from what the sources say
 * without reading either, which is the whole typographic argument of the
 * interface.
 *
 * Reference markers are rendered as raised numerals tied to the cards in the
 * margin, the way an apparatus ties a gloss to its text.
 */
export function AnswerProse({
  text,
  activeCitation,
  onCitationHover,
}: {
  text: string;
  activeCitation: number | null;
  onCitationHover: (index: number | null) => void;
}) {
  return (
    <div className="space-y-5">
      {text.split("\n\n").map((paragraph, paragraphIndex) => (
        <p
          key={paragraphIndex}
          className={cn(
            "font-reading text-[1.0625rem] leading-[1.7] text-ink",
            // The closing paragraph is always the scholar referral; it is
            // advice about the answer rather than part of it, so it sits back.
            paragraphIndex === text.split("\n\n").length - 1 && "text-ink-muted",
          )}
        >
          {renderWithMarkers(paragraph, activeCitation, onCitationHover)}
        </p>
      ))}
    </div>
  );
}

/** Split prose on `[n]` markers and render each as a reference. */
function renderWithMarkers(
  paragraph: string,
  activeCitation: number | null,
  onHover: (index: number | null) => void,
) {
  const parts = paragraph.split(/(\[\d+\])/g);

  return parts.map((part, index) => {
    const match = /^\[(\d+)\]$/.exec(part);
    if (!match) return <Fragment key={index}>{part}</Fragment>;

    const marker = Number(match[1]);
    return (
      // A real <sup> rather than a transformed inline-flex. A translated box
      // leaves its original footprint in the line, which pushed markers onto
      // a line of their own — superscript keeps the reference inside the
      // sentence, where an apparatus marker belongs.
      <sup key={index} className="mx-px leading-none">
        <button
          type="button"
          onMouseEnter={() => onHover(marker)}
          onMouseLeave={() => onHover(null)}
          onFocus={() => onHover(marker)}
          onBlur={() => onHover(null)}
          aria-label={`Source ${marker}`}
          className={cn(
            "rounded-[2px] border px-[3px] py-px font-mono text-[0.5625rem] tabular transition-colors",
            activeCitation === marker
              ? "border-accent bg-accent text-ground"
              : "border-accent/30 bg-accent-wash text-accent hover:border-accent/70",
          )}
        >
          {marker}
        </button>
      </sup>
    );
  });
}
