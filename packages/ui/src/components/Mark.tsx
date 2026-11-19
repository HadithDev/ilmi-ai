/**
 * The mark: an isnad.
 *
 * Three narrators on a chain — the transmission of a narration, which is both
 * the subject of the corpus and the operating principle of the system. Every
 * claim here carries a chain back to a named source, so the identity is that
 * idea rather than a dome or a crescent.
 *
 * ── Why the chain descends ─────────────────────────────────────────────────
 * It used to be drawn as three dots stacked on a vertical line. That is a
 * correct picture of a chain and, at 20px in a header beside a panel toggle,
 * it is also exactly the glyph every application on the reader's machine uses
 * for an overflow menu — so the logo read as a button nobody could click.
 * Offsetting each node turns the same three links into a line of descent,
 * which is what an isnad actually is, and which no interface anywhere uses to
 * mean "more options".
 *
 * Node size decreases down the chain: the narration arrives through the last,
 * smallest link, and the reader is at the open end of it.
 *
 * Drawn rather than lettered, so it reads at 16px in a browser tab.
 */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label="Ilmi"
      className="shrink-0"
    >
      <path
        d="M6.5 4.5 L12 12 L17.5 19.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.35"
      />
      <circle cx="6.5" cy="4.5" r="2.75" fill="currentColor" />
      <circle cx="12" cy="12" r="2.25" fill="currentColor" opacity="0.75" />
      <circle cx="17.5" cy="19.5" r="1.75" fill="currentColor" opacity="0.5" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2 text-accent">
      <Mark />
      <span className="font-reading text-[1.0625rem] tracking-tight text-ink">Ilmi</span>
    </span>
  );
}
