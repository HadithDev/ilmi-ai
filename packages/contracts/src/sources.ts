/**
 * The source registry.
 *
 * Every text in this system came from somewhere, and that somewhere determines
 * what may be claimed about it. This file is where "somewhere" is enumerated.
 *
 * ┌─ Why this replaced a literal ──────────────────────────────────────────┐
 * │ Both ingestion contracts declared                                      │
 * │     sourceSystem: z.literal("hadith-translation")                      │
 * │ which was right while one source existed and makes a book from         │
 * │ Shamela, OpenITI, or a typed-up edition IMPOSSIBLE TO VALIDATE. Books  │
 * │ were therefore a contract change rather than an addition.              │
 * │                                                                       │
 * │ Changing a literal to an enum while one source exists is this file.    │
 * │ Doing it once four corpora depend on the shape means touching every    │
 * │ writer, every projection and the upstream producer at the same time.   │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * See `.claude/kb/decisions/adr-006-source-registry.md`.
 */

import { z } from "zod";
import { EpistemicRung, ProvenanceTier } from "./domain.ts";

/**
 * Sources that may publish into this system.
 *
 * An enum rather than a free string: a source we have not described is a
 * source whose review posture we do not know, and defaulting that would be the
 * same mistake as defaulting a grade. Add the id here *and* a descriptor below
 * in the same change.
 *
 * Only one entry today. That is honest — the book corpora are not sourced yet,
 * and inventing ids for them would be describing work nobody has scoped.
 */
export const SourceId = z.enum(["hadith-translation"]);
export type SourceId = z.infer<typeof SourceId>;

/**
 * How much human attention a source's material carries by default.
 *
 * Per source rather than per item because it is a property of the pipeline the
 * material came through, not of the material. An item may override it upward —
 * a reviewed passage in an otherwise unreviewed corpus — but never silently
 * downward.
 */
export const ReviewPosture = z.enum([
  /** A named person signs off individual items. */
  "human_reviewed",
  /** A machine pipeline verified the text against its source; no person read it. */
  "machine_checked",
  /** Bulk imported. Nobody has looked at it. */
  "unreviewed",
]);
export type ReviewPosture = z.infer<typeof ReviewPosture>;

export interface SourceDescriptor {
  id: SourceId;
  /** How this source is named in a citation shown to a reader. */
  name: string;
  /**
   * What this source's material is, epistemically, unless an item says
   * otherwise. A source carrying several rungs declares the *weakest* it can
   * emit, so a mis-tagged item fails conservatively.
   */
  maxRung: EpistemicRung;
  /** Sovereign unless stated — web-derived sources would be `fed`. */
  tier: ProvenanceTier;
  reviewPosture: ReviewPosture;
  /** Why the posture is what it is. Shown in operator tooling, not to readers. */
  note: string;
}

/**
 * The registry.
 *
 * `maxRung` is `interpretation` for the Hadith Translation system because it
 * publishes three different kinds of material — Qur'anic text (`revelation`),
 * narrations (`transmitted`) and tafsir (`interpretation`) — and the weakest of
 * those is what the source as a whole can promise.
 *
 * `reviewPosture` is `machine_checked`, not `human_reviewed`, and that is the
 * load-bearing entry. Measured 2026-11-08: of 129,363 translations at the
 * terminal `PROCESSED` stage, 22,537 carry a human sign-off — and four of the
 * six canonical collections have none at all. Declaring the source
 * `human_reviewed` would be true of a sixth of it.
 */
export const SOURCES: Record<SourceId, SourceDescriptor> = {
  "hadith-translation": {
    id: "hadith-translation",
    name: "Hadith Translation",
    maxRung: "interpretation",
    tier: "sovereign",
    reviewPosture: "machine_checked",
    note:
      "Publishes hadith, the Qur'an and tafsir. Hadith reach PROCESSED via an AI checking agent; " +
      "a minority additionally carry a named human sign-off, which travels per item as " +
      "provenance.verification. Tafsir is bulk-imported and unreviewed.",
  },
};

export function describeSource(id: SourceId): SourceDescriptor {
  const descriptor = SOURCES[id];
  if (!descriptor) {
    // Unreachable through the schema, reachable through a cast. Loud beats a
    // silently undefined posture.
    throw new Error(`unknown source "${id}" — add a descriptor to SOURCES`);
  }
  return descriptor;
}

/**
 * Would this source's material be citable as evidence?
 *
 * A source-level check only. It does not license an individual item: the path
 * tier and the item's own rung still decide, and a `fed` source short-circuits
 * the question entirely.
 */
export const isCitableSource = (id: SourceId): boolean => describeSource(id).tier === "sovereign";
