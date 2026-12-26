/**
 * The committed list of tafsir source files, and the door they come through.
 *
 * `qul-tafsir-sources.json` names every QUL tafsir export: its public URL, and
 * the md5 and size of the file that was checked and imported. The md5 is the
 * contract. If QUL re-exports a file, the download no longer matches, that one
 * edition is refused and logged, and the list is updated deliberately in a
 * commit. A re-export is never taken in silently. See domain/tafsir.md.
 */

import { z } from "zod";
import manifest from "./qul-tafsir-sources.json" with { type: "json" };

/**
 * QUL's language names to ISO 639-1. Explicit on purpose: upstream's
 * normaliser turned unrecognised languages into Arabic (CLAUDE.md, "traps").
 * A name missing from this table fails the manifest check rather than
 * defaulting to anything.
 */
export const QUL_LANGUAGES: Readonly<Record<string, string>> = {
  Albanian: "sq",
  Arabic: "ar",
  Assamese: "as",
  Azeri: "az",
  Bengali: "bn",
  Bosnian: "bs",
  "Central Khmer": "km",
  Chinese: "zh",
  English: "en",
  French: "fr",
  Fulah: "ff",
  Hindi: "hi",
  Indonesian: "id",
  Italian: "it",
  Japanese: "ja",
  Kurdish: "ku",
  "Kyrgyz, Kirghiz": "ky",
  Malayalam: "ml",
  Pashto: "ps",
  Persian: "fa",
  Russian: "ru",
  Serbian: "sr",
  "Sinhala, Sinhalese": "si",
  Spanish: "es",
  Tagalog: "tl",
  Tamil: "ta",
  Telugu: "te",
  Thai: "th",
  Turkish: "tr",
  "Uighur, Uyghur": "ug",
  Urdu: "ur",
  Uzbek: "uz",
  Vietnamese: "vi",
};

export const TafsirSourceFile = z
  .object({
    qulId: z.number().int().positive(),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    languageName: z.string().min(1),
    language: z.string().regex(/^[a-z]{2}$/),
    qulFileId: z.number().int().positive(),
    filename: z.string().min(1),
    url: z.string().url().startsWith("https://static-cdn.tarteel.ai/qul-exports/"),
    bytes: z.number().int().positive(),
    md5: z.string().regex(/^[0-9a-f]{32}$/),
    qulUpdatedOn: z.string().nullable(),
    /** Ayahs where the file's repeated rows disagree and the later copy is the right one. Why goes in `note`. */
    laterCopyWins: z.array(z.string().regex(/^\d{1,3}:\d{1,3}$/)).min(1).optional(),
    /** The export was checked and carries no text at all; it is logged as `empty`, not imported. */
    knownEmpty: z.literal(true).optional(),
    note: z.string().min(1).optional(),
  })
  .refine((f) => !(f.laterCopyWins || f.knownEmpty) || f.note, {
    message: "laterCopyWins and knownEmpty must say why in note",
  })
  .refine((f) => QUL_LANGUAGES[f.languageName] === f.language, {
    message: "language does not match the QUL_LANGUAGES table",
  });
export type TafsirSourceFile = z.infer<typeof TafsirSourceFile>;

const Manifest = z.object({
  source: z.literal("qul"),
  editions: z.array(TafsirSourceFile).min(1),
});

/** The committed QUL tafsir list, validated. Throws if the file has drifted from its schema. */
export function qulTafsirSources(): TafsirSourceFile[] {
  const parsed = Manifest.parse(manifest);
  const seen = new Set<number>();
  for (const e of parsed.editions) {
    if (seen.has(e.qulId)) throw new Error(`duplicate qulId ${e.qulId} in qul-tafsir-sources.json`);
    seen.add(e.qulId);
  }
  return parsed.editions;
}

export function qulEditionId(qulId: number): string {
  return `qul:${qulId}`;
}
