import { Check, ChevronDown, Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { AgentStep } from "@ilmi/contracts";
import { cn } from "@ilmi/ui";

/**
 * What Ilmi did for this answer, step by step, as it did it.
 *
 * Every line comes from the agent — the route and the router's reason, the
 * phrasings searched and the references found, the judge's verdict, the model
 * that served each step, the quotation check. Nothing here is written by the
 * client; a step the agent did not take never appears. See adr-020.
 *
 * Open while the answer is being worked on, so a reader watches it happen;
 * folded to one line once it is done, because by then the answer is the
 * thing to read. One tap reopens it, from history too: the trail is stored.
 */
export function WorkTrail({ trail, live }: { trail: AgentStep[]; live: boolean }) {
  // null follows the answer's state; a tap pins it either way.
  const [pinned, setPinned] = useState<boolean | null>(null);
  const open = pinned ?? live;

  if (trail.length === 0) return null;

  const last = trail[trail.length - 1]!;
  const elapsed = ((last.startedMs + (last.durationMs ?? 0)) / 1000).toFixed(1);
  const running = trail.find((s) => s.state === "running");
  const summary = live
    ? running
      ? running.title
      : "Working"
    : `Worked for ${elapsed}s · ${trail.length} step${trail.length === 1 ? "" : "s"}`;

  return (
    <section className="mb-6" aria-live={live ? "polite" : "off"}>
      <button
        type="button"
        onClick={() => setPinned(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 py-1 text-sm text-ink-muted transition-colors hover:text-ink"
      >
        {live && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
        <span>{summary}</span>
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>

      {open && (
        <ol className="mt-3 space-y-0 border-s border-line ps-4">
          {trail.map((step) => (
            <li key={step.id} className="rise pb-3 last:pb-0">
              <p className="flex items-start gap-2 text-sm text-ink">
                <StepIcon state={step.state} />
                <span className="min-w-0">
                  {step.title}
                  {step.model && (
                    <span className="ms-2 font-mono text-[11px] text-ink-faint">{shortModel(step.model)}</span>
                  )}
                  {step.durationMs !== undefined && (
                    <span className="ms-2 text-[11px] text-ink-faint">{(step.durationMs / 1000).toFixed(1)}s</span>
                  )}
                </span>
              </p>
              {step.detail.length > 0 && (
                <ul className="mt-1 ms-6 space-y-0.5 text-xs text-ink-muted">
                  {step.detail.map((line, i) => (
                    <li key={i} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function StepIcon({ state }: { state: AgentStep["state"] }) {
  if (state === "running") return <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-ink-muted" aria-label="running" />;
  if (state === "failed") return <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rubric" aria-label="failed" />;
  return <Check className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-label="done" />;
}

/** "z-ai/glm-5.4" → "glm-5.4". The vendor prefix is noise to a reader. */
function shortModel(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1);
}
