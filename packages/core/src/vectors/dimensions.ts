/**
 * The width of every vector in this system.
 *
 * ONE constant, deliberately. There were two: `VECTOR_DIMENSIONS` in the
 * graph's schema and `BGE_M3_DIMENSIONS` in the embedding provider, with a
 * comment on the second saying it "must equal" the first and nothing anywhere
 * asserting it. Two numbers that must agree and do not check each other is a
 * silent failure waiting for someone to change a model.
 *
 * It lives here because the STORE is what declares the width it accepts: a
 * collection is created with this size, and a vector of any other width is
 * refused before it is written. The embedding provider now checks ITSELF
 * against this rather than carrying its own copy.
 *
 * Changing it invalidates the entire corpus. Vectors of different widths in
 * one index make cosine distance meaningless, and nothing fails — retrieval
 * simply returns the wrong narrations.
 */
export const VECTOR_DIMENSIONS = 1024;
