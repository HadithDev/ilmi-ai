/**
 * Loading and validating the gold set.
 *
 * The gold set is the project's most valuable artifact and the easiest to
 * corrupt by hand — so it is schema-validated on load. A malformed entry fails
 * loudly here rather than silently scoring as a miss and quietly depressing
 * every number that follows.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { Language, Sufficiency } from "@ilmi/contracts";

export const GoldEntry = z.object({
  id: z.string().min(1),
  language: Language,
  question: z.string().min(1),
  expect: z.object({
    /** Required for the answer to be correct. Drives recall. */
    must: z.array(z.string()).default([]),
    /** Improves the answer; absence is not a failure. */
    should: z.array(z.string()).default([]),
    /** Set to "none" for questions the corpus genuinely cannot answer. */
    sufficiency: Sufficiency.default("sufficient"),
  }),
  /** Why this entry exists — what it would catch if retrieval regressed. */
  note: z.string().optional(),
});
export type GoldEntry = z.infer<typeof GoldEntry>;

export async function loadGoldSet(dir: string): Promise<GoldEntry[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".yaml"));

  const entries: GoldEntry[] = [];
  for (const file of files) {
    const raw = parse(await readFile(join(dir, file), "utf8")) as unknown;
    const parsed = z.array(GoldEntry).safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid gold set in ${file}:\n${JSON.stringify(parsed.error.issues, null, 2)}`);
    }
    entries.push(...parsed.data);
  }

  // Duplicate ids would make two entries indistinguishable in a report, and
  // the report is the whole point.
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) throw new Error(`Duplicate gold entry id: ${entry.id}`);
    seen.add(entry.id);
  }

  return entries;
}
