/**
 * What the library holds.
 *
 * Unauthenticated, deliberately. "What can this cite?" is the question a
 * visitor should be able to answer before deciding whether to trust the thing
 * — putting it behind a login would mean asking for credentials before
 * disclosing the basis for every answer, which is backwards for a system whose
 * whole claim is that its basis is inspectable.
 */

import { Hono } from "hono";
import { LibraryResponse, type CollectionHolding } from "@ilmi/contracts";
import { librarySummary } from "@ilmi/core";
import type { AppEnv } from "../app.ts";

export const library = new Hono<AppEnv>();

library.get("/library", async (c) => {
  const { graph } = c.get("container");
  const collections: CollectionHolding[] = await librarySummary(graph);

  const totals = collections.reduce(
    (acc, x) => ({
      collections: acc.collections + 1,
      hadith: acc.hadith + x.hadithCount,
      translations: acc.translations + x.translationCount,
      enriched: acc.enriched + x.enrichedCount,
    }),
    { collections: 0, hadith: 0, translations: 0, enriched: 0 },
  );

  // Parsed on the way out as well as the way in. The counts are assembled from
  // a Cypher aggregation where a null turns into a NaN silently, and a NaN
  // rendered on a page reads as a bug in the page rather than in the query.
  return c.json(LibraryResponse.parse({ collections, totals }));
});
