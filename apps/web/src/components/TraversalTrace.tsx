import { useState } from "react";
import { cn } from "@ilmi/ui";


/**
 * How the evidence was reached.
 *
 * Nothing else in this category of product shows this, and it costs almost
 * nothing to emit because the agent is walking these edges anyway. Two things
 * it earns: a reader can see that an answer rests on a scholar-verified
 * relationship rather than a similarity guess, and when an answer is wrong it
 * is the first place to look.
 *
 * Collapsed by default — it is an instrument panel, not part of the reading.
 */
export function TraversalTrace({
  traversal,
}: {
  traversal: Array<{ from: string; edge: string; to: string; status: string }>;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section className="mt-8 border-t border-line/60 pt-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase transition-colors hover:text-accent"
      >
        {open ? "Hide" : "Show"} retrieval path · {traversal.length} hops
      </button>

      {open && (
        <ol className="mt-4 space-y-0">
          {traversal.map((step, index) => (
            <li key={index} className="relative flex gap-4 pb-4 last:pb-0">
              {/* Connector, drawn only between steps. */}
              {index < traversal.length - 1 && (
                <span aria-hidden className="absolute start-[3px] top-3 bottom-0 w-px bg-line" />
              )}
              <span
                aria-hidden
                className={cn(
                  "mt-[7px] size-[7px] shrink-0 rounded-full",
                  step.status === "verified" ? "bg-accent" : "bg-line-strong",
                )}
              />
              <div className="min-w-0 font-mono text-xs">
                <p className="truncate text-ink-muted">{step.from}</p>
                <p className="my-0.5 flex items-center gap-2">
                  <span
                    className={cn(
                      "tracking-wide",
                      step.status === "verified" ? "text-accent" : "text-ink-faint",
                    )}
                  >
                    {step.edge}
                  </span>
                  {step.status === "verified" && (
                    // The distinction that matters: this hop was signed off by
                    // a scholar, not inferred by a model.
                    <span className="rounded-sm bg-accent-wash px-1 py-px text-[0.5625rem] tracking-widest text-accent uppercase">
                      scholar-verified
                    </span>
                  )}
                </p>
                <p className="truncate text-ink">{step.to}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
