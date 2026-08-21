/**
 * The mark: an isnad.
 *
 * Three nodes on a chain — the transmission of a narration, which is both the
 * subject of the corpus and the operating principle of the system. Every claim
 * here carries a chain back to a named source, so the identity is that idea
 * rather than a dome or a crescent.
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
      <line x1="12" y1="5" x2="12" y2="19" stroke="currentColor" strokeWidth="1.25" opacity="0.35" />
      <circle cx="12" cy="4" r="2.75" fill="currentColor" />
      <circle cx="12" cy="12" r="2.25" fill="currentColor" opacity="0.75" />
      <circle cx="12" cy="20" r="1.75" fill="currentColor" opacity="0.5" />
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
