/**
 * Domain errors.
 *
 * Core throws these; the HTTP layer maps them to status codes in exactly one
 * place (`apps/server/src/middleware/error.ts`). Routes therefore contain no
 * try/catch, and core contains no knowledge of HTTP.
 */

/** Base class so the error middleware can distinguish ours from anything else. */
export abstract class IlmiError extends Error {
  abstract readonly code: string;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Input failed validation at the edge. */
export class ValidationError extends IlmiError {
  readonly code = "validation_error";
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** A requested resource does not exist. */
export class NotFoundError extends IlmiError {
  readonly code = "not_found";
}

/**
 * Retrieval ran to completion and found nothing usable.
 *
 * Not an error in the HTTP sense — the caller turns this into a `sufficiency:
 * "none"` answer. It exists as a distinct type so that "we looked and found
 * nothing" can never be confused with "the lookup failed", which would
 * otherwise be reported to a user as though the corpus were silent.
 */
export class NoEvidenceError extends IlmiError {
  readonly code = "no_evidence";
}

/** A dependency (graph, model provider, queue) failed or timed out. */
export class UpstreamError extends IlmiError {
  readonly code = "upstream_error";
  constructor(
    message: string,
    readonly service: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** Configuration is missing or malformed. Thrown at boot, never at runtime. */
export class ConfigError extends IlmiError {
  readonly code = "config_error";
}
