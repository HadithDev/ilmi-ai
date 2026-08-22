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
  streaming = false,
}: {
  text: string;
  activeCitation: number | null;
  onCitationHover: (index: number | null) => void;
  /** Shows a caret at the end while tokens are still arriving. */
  streaming?: boolean;
}) {
  const paragraphs = text.split("\n\n");

  // Before the first token lands there is nothing to render but the answer is
  // not empty — a pulsing placeholder reads as "working", where an empty
  // column reads as "broken".
  if (streaming && text.length === 0) {
    return (
      <div className="space-y-3" aria-live="polite" aria-busy="true">
        <span className="block h-4 w-3/4 animate-pulse rounded bg-line" />
        <span className="block h-4 w-full animate-pulse rounded bg-line" />
        <span className="block h-4 w-5/6 animate-pulse rounded bg-line" />
      </div>
    );
  }

  return (
    <div className="space-y-5" aria-live="polite">
      {paragraphs.map((paragraph, paragraphIndex) => (
        <p
          key={paragraphIndex}
          className={cn(
            "font-reading text-[1.0625rem] leading-[1.7] text-ink",
            // The closing paragraph is always the scholar referral; it is
            // advice about the answer rather than part of it, so it sits back.
            !streaming && paragraphIndex === paragraphs.length - 1 && "text-ink-muted",
          )}
        >
          {renderWithMarkers(paragraph, activeCitation, onCitationHover)}
          {streaming && paragraphIndex === paragraphs.length - 1 && (
            <span
              aria-hidden
              className="ms-0.5 inline-block h-[1em] w-[2px] translate-y-[0.15em] animate-pulse bg-accent"
            />
          )}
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
