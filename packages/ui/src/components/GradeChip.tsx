import { cn } from "../lib/cn.ts";

/**
 * Authenticity grading.
 *
 * Set in vermilion — the colour scribes reserved for rubrication, including
 * the grading marks in hadith manuscripts. It is the only element in the
 * interface allowed to use that hue, so it never has to compete for meaning.
 *
 * Never hidden behind a disclosure. A citation whose grade you have to click
 * to see is a citation the reader will not check.
 */
export function GradeChip({ grade, className }: { grade: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5",
        "font-mono text-[0.6875rem] leading-none tracking-wider uppercase",
        "border-rubric/40 bg-rubric-wash text-rubric",
        className,
      )}
    >
      <span aria-hidden className="size-1 rounded-full bg-rubric" />
      {grade}
    </span>
  );
}
