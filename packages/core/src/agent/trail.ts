/**
 * The live work trail — what the agent did for an answer, step by step.
 *
 * Steps are opened and closed by the code that does the work, with titles
 * built from the outcome it got. That is the whole design: a trail written
 * anywhere else (a list of stages, a timer) would describe what the agent is
 * supposed to do rather than what it did, and a reader cannot tell the two
 * apart. See `.claude/kb/decisions/adr-020-live-work-trail.md`.
 */

import type { AgentStep, AgentStepKind } from "@ilmi/contracts";

export interface StepHandle {
  /** The model that actually served this step. Emitted at once, so a client
   *  shows it while the step is still running. */
  model(id: string): void;
  done(title: string, detail?: readonly string[]): void;
  fail(title: string, detail?: readonly string[]): void;
}

export interface Trail {
  start(kind: AgentStepKind, title: string, detail?: readonly string[]): StepHandle;
  /** Every step so far, in the order they started. */
  steps(): AgentStep[];
}

/** Longest detail line kept. A phrasing or a reason, not a document. */
const DETAIL_CHARS = 300;
const DETAIL_LINES = 12;

export function createTrail(emit: (step: AgentStep) => void, now: () => number = Date.now): Trail {
  const t0 = now();
  const order: AgentStep[] = [];
  const counts = new Map<AgentStepKind, number>();

  const clean = (detail: readonly string[] | undefined) =>
    (detail ?? [])
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, DETAIL_LINES)
      .map((line) => (line.length > DETAIL_CHARS ? `${line.slice(0, DETAIL_CHARS)}…` : line));

  return {
    start(kind, title, detail) {
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      const step: AgentStep = {
        id: `${kind}-${n}`,
        kind,
        state: "running",
        title,
        detail: clean(detail),
        startedMs: Math.max(0, Math.round(now() - t0)),
      };
      order.push(step);
      emit({ ...step });

      let finished = false;
      const finish = (state: "done" | "failed", title: string, extra?: readonly string[]) => {
        // A step closes once. A second close is a bug in the caller, and
        // silently overwriting the first outcome would rewrite history.
        if (finished) return;
        finished = true;
        step.state = state;
        step.title = title;
        if (extra) step.detail = clean(extra);
        step.durationMs = Math.max(0, Math.round(now() - t0 - step.startedMs));
        emit({ ...step, detail: [...step.detail] });
      };

      return {
        model(id) {
          if (finished || step.model === id) return;
          step.model = id;
          emit({ ...step, detail: [...step.detail] });
        },
        done: (t, d) => finish("done", t, d),
        fail: (t, d) => finish("failed", t, d),
      };
    },
    steps: () => order.map((s) => ({ ...s, detail: [...s.detail] })),
  };
}

/**
 * A queue a generator can drain while other work is still pushing into it.
 *
 * The streaming answer used to collect stages during planning and replay them
 * once planning had finished — so "searching" and "judging" arrived together,
 * after both were over. Draining this while the plan runs is what makes the
 * trail live.
 */
export function createLiveQueue<E>() {
  const items: E[] = [];
  let wake: (() => void) | null = null;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  return {
    push(item: E) {
      items.push(item);
      poke();
    },
    /** Everything queued right now, without waiting. */
    *flush(): Generator<E> {
      while (items.length > 0) yield items.shift()!;
    },
    /** Yield items as they arrive until `work` settles, then whatever is left.
     *  Does not rethrow: the caller awaits `work` itself for its result. */
    async *until(work: Promise<unknown>): AsyncGenerator<E> {
      let settled = false;
      work.then(
        () => {},
        () => {},
      ).finally(() => {
        settled = true;
        poke();
      });
      while (true) {
        while (items.length > 0) yield items.shift()!;
        if (settled) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}
