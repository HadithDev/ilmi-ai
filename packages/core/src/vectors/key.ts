/**
 * How a vector is identified.
 *
 * Derived, never generated, and derived the SAME way everywhere. That is what
 * makes a corpus movable between stores without re-deriving it — and
 * re-deriving means paying for enrichment again, one model call per narration,
 * which is the only genuinely expensive step in the system.
 *
 * The key is `hadithId:kind:language:hash(text)`. The text is in it because a
 * narration carries many vectors of one kind — roughly fourteen generated
 * questions — distinguished by nothing else. It is hashed because the key is
 * an identifier and a question can be a whole sentence.
 *
 * Lived in `graph/embeddings.ts` when the graph was the only store. It is not
 * a graph concern and never was.
 */

/**
 * FNV-1a, 32 bits.
 *
 * Not a security hash and not trying to be: a collision costs one overwritten
 * vector among hundreds of thousands. It is here to keep an indexed key
 * bounded, and because it is trivial to reimplement identically in another
 * language if a producer ever needs to.
 */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** The store-independent identity of one vector. */
export function vectorKey(
  hadithId: string,
  kind: string,
  language: string,
  textHash: string,
): string {
  return `${hadithId}:${kind}:${language}:${textHash}`;
}
