/**
 * What the library holds, as the browser sees it.
 *
 * Shared so the sources page cannot drift from the server: a renamed field is
 * a compile error on both sides rather than an empty column nobody notices.
 */

import { z } from "zod";

export const CollectionHolding = z.object({
  name: z.string().min(1),
  /**
   * Distinct narrations. **This is what a reader means by "how many ahadith".**
   * Kept separate from `translationCount` because they differ by roughly 3x —
   * one narration carries Arabic, English and Urdu — and conflating them
   * overstates the corpus threefold.
   */
  hadithCount: z.number().int().nonnegative(),
  translationCount: z.number().int().nonnegative(),
  byLanguage: z.object({
    ar: z.number().int().nonnegative(),
    en: z.number().int().nonnegative(),
    ur: z.number().int().nonnegative(),
  }),
  chapterCount: z.number().int().nonnegative(),
  /**
   * Narrations that carry embeddings, and are therefore reachable by
   * retrieval. A narration in the graph without them is present and
   * uncitable — so a sources page that showed only `hadithCount` would
   * promise more than the system can answer from.
   */
  enrichedCount: z.number().int().nonnegative(),
  lastUpdatedAt: z.string().nullable(),
});
export type CollectionHolding = z.infer<typeof CollectionHolding>;

export const LibraryResponse = z.object({
  collections: z.array(CollectionHolding),
  totals: z.object({
    collections: z.number().int().nonnegative(),
    hadith: z.number().int().nonnegative(),
    translations: z.number().int().nonnegative(),
    enriched: z.number().int().nonnegative(),
  }),
});
export type LibraryResponse = z.infer<typeof LibraryResponse>;
