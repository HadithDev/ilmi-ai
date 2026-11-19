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
            // Ink, not malachite. A blinking accent-coloured caret spends the
            // one reserved colour on "still typing", which is the least
            // important thing on the page.
            <span
              aria-hidden
              className="ms-0.5 inline-block h-[1em] w-[2px] translate-y-[0.15em] animate-pulse bg-ink-faint"
            />
          )}
        </p>
      ))}
    </div>
  );
}

/**
 * Split prose on `[n]` markers and render each as a reference.
 *
 * The marker was a bordered, tinted, accent-coloured box — four signals for
 * one numeral, repeated a dozen times a paragraph, which speckled the prose
 * and broke the line. It is now a plain raised numeral on a quiet ground; the
 * reserved malachite appears only on the one the reader is pointing at, which
 * is the moment the tie to the margin actually matters.
 */
function renderWithMarkers(
  paragraph: string,
  activeCitation: number | null,
  onHover: (index: number | null) => void,
) {
  // Two things are lifted out of the run of text: reference markers, and the
  // salawat ligature, which Amiri draws at about twice the height of the
  // surrounding Latin and which therefore lands on the line above.
  const parts = paragraph.split(/(\[\d+\]|[\uFDFA\uFDFB])/g);

  return parts.map((part, index) => {
    if (part === "\uFDFA" || part === "\uFDFB") {
      return (
        <span key={index} className="salawat">
          {part}
        </span>
      );
    }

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
            "rounded-[3px] px-[4px] py-px font-mono text-[0.625rem] tabular transition-colors",
            activeCitation === marker
              ? "bg-accent text-surface"
              : "bg-raised text-ink-muted hover:text-ink",
          )}
        >
          {marker}
        </button>
      </sup>
    );
  });
}
