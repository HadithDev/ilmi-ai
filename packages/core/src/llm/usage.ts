/**
 * What a model call actually cost, in tokens.
 *
 * Reported by the provider, never estimated here. A character count divided by
 * four is a plausible-looking number that is wrong by a different amount for
 * every language this system answers in — and Arabic and Urdu are two of the
 * three — so a user's daily allowance would mean something different depending
 * on which language they asked in. If a provider does not report usage, this
 * records zero and the shortfall is visible, rather than being papered over
 * with arithmetic nobody can check.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}

export function totalTokens(usage: TokenUsage): number {
  return usage.inputTokens + usage.outputTokens;
}

/**
 * Collects usage across the several model calls one answer makes.
 *
 * An answer is not one call — sufficiency judging, query transformation and
 * generation are separate requests, and a limit that counted only the visible
 * one would undercount by whatever the invisible ones spent.
 */
export function createUsageMeter() {
  let total: TokenUsage = NO_USAGE;
  return {
    record(usage: TokenUsage) {
      total = addUsage(total, usage);
    },
    get total(): TokenUsage {
      return total;
    },
  };
}
