import { cn } from "../lib/cn.ts";

/**
 * Authenticity grading.
 *
 * Set in vermilion — the colour scribes reserved for rubrication, including
 * the grading marks in hadith manuscripts. It is the only element in the
 * interface allowed to use that hue, so it never has to compete for meaning.
 *
 * One signal, not three. This previously carried a border, a tinted ground, a
 * filled dot AND the vermilion itself to say a single thing; the ground and
 * the colour now say it alone. The word stays lowercase because these are
 * transliterations — `sahih`, `hasan`, `da'if` — and uppercasing a
 * transliteration makes it read as a status code rather than a term of art.
 *
 * Never hidden behind a disclosure. A citation whose grade you have to click
 * to see is a citation the reader will not check.
 */
export function GradeChip({ grade, className }: { grade: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-sm bg-rubric-wash px-1.5 py-0.5",
        "font-mono text-[0.6875rem] leading-none text-rubric",
        className,
      )}
    >
      {grade}
    </span>
  );
}
