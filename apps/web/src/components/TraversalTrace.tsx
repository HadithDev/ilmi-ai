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
 *
 * The verified/inferred distinction is carried by ink weight rather than by
 * the accent. It is the one real signal in here, but this panel is shut on
 * every screen a reader will normally see, and spending the page's single
 * reserved colour on something usually invisible is how an accent stops
 * meaning anything where it IS visible.
 */
export function TraversalTrace({
  traversal,
}: {
  traversal: Array<{ from: string; edge: string; to: string; status: string }>;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section className="mt-8 border-t border-line pt-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="link py-1 text-xs text-ink-muted transition-colors hover:text-ink"
      >
        {open ? "Hide retrieval path" : "Show retrieval path"} · {traversal.length} hops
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
                  step.status === "verified" ? "bg-ink" : "bg-line-strong",
                )}
              />
              <div className="min-w-0 font-mono text-xs">
                <p className="truncate text-ink-muted">{step.from}</p>
                <p className="my-0.5 flex flex-wrap items-center gap-x-2">
                  <span
                    className={cn(
                      step.status === "verified" ? "text-ink" : "text-ink-faint",
                    )}
                  >
                    {step.edge}
                  </span>
                  {step.status === "verified" && (
                    // The distinction that matters: this hop was signed off by
                    // a scholar, not inferred by a model.
                    <span className="text-ink-faint">scholar-verified</span>
                  )}
                </p>
                <p className="truncate text-ink-muted">{step.to}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
