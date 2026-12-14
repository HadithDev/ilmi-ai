/**
 * The citation contract's invariants.
 *
 * Each of these guards a specific way an answer could mislead a reader, and
 * each was expressible before `Citation` became a union:
 *
 *  - a verse or a commentary could not be cited at all;
 *  - a hadith could be rendered with a bare grade nobody had assessed;
 *  - a commentary could be shown without naming whose reading it was.
 *
 * The third is the one worth a test rather than a comment: an unattributed
 * interpretation is indistinguishable from a claim about what Islam says, and
 * that is the most serious error this system can make.
 */

import { describe, expect, it } from "bun:test";
import {
  AskRequest,
  Citation,
  citationGradeIsUnassessed,
  citationNeedsAttribution,
} from "./ask.ts";

const hadith = {
  kind: "hadith",
  rung: "transmitted",
  sourceSystem: "hadith-translation",
  hadithId: "1",
  reference: "Sahih Bukhari 1933",
  collection: "Sahih Bukhari",
  grade: "sahih",
  gradeAssessed: false,
  verification: "ai_checked",
  text: { en: "Whoever forgets…" },
  usedFor: "the forgetfulness exception",
};

const verse = {
  kind: "verse",
  rung: "revelation",
  sourceSystem: "hadith-translation",
  verseKey: "4:34",
  surah: 4,
  ayah: 34,
  textUthmani: "ٱلرِّجَالُ قَوَّٰمُونَ",
  translations: { en: "Men are the protectors…" },
  usedFor: "the qawwam obligation",
};

const tafsir = {
  kind: "tafsir",
  rung: "interpretation",
  sourceSystem: "hadith-translation",
  sectionId: "s1",
  verseKey: "4:34",
  edition: { name: "Ibn Kathir English", language: "en" },
  excerpt: "…",
  reviewState: "imported",
  usedFor: "how 4:34 has been read",
};

describe("Citation accepts every corpus in the graph", () => {
  it.each([
    ["hadith", hadith],
    ["verse", verse],
    ["tafsir", tafsir],
  ])("accepts a %s citation", (_kind, input) => {
    expect(Citation.safeParse(input).success).toBe(true);
  });
});

describe("a citation cannot hide what it does not know", () => {
  it("refuses a hadith with no gradeAssessed", () => {
    const { gradeAssessed, ...without } = hadith;
    expect(Citation.safeParse(without).success).toBe(false);
  });

  it("reports an unassessed grade so a renderer can qualify it", () => {
    const parsed = Citation.parse(hadith);
    expect(citationGradeIsUnassessed(parsed)).toBe(true);
    expect(citationGradeIsUnassessed(Citation.parse({ ...hadith, gradeAssessed: true }))).toBe(false);
  });
});

describe("attribution is structural, not optional", () => {
  it("refuses a tafsir citation with no edition", () => {
    const { edition, ...without } = tafsir;
    expect(Citation.safeParse(without).success).toBe(false);
  });

  it("refuses an edition with an empty name", () => {
    expect(
      Citation.safeParse({ ...tafsir, edition: { name: "", language: "en" } }).success,
    ).toBe(false);
  });

  it("requires attribution for interpretation and not for a narration", () => {
    expect(citationNeedsAttribution(Citation.parse(tafsir))).toBe(true);
    expect(citationNeedsAttribution(Citation.parse(hadith))).toBe(false);
    expect(citationNeedsAttribution(Citation.parse(verse))).toBe(false);
  });
});

describe("a citation cannot misstate what kind of claim it is", () => {
  it("refuses a verse claiming to be a transmitted report", () => {
    // Each variant pins its own rung with a literal, so the pairing cannot be
    // mismatched — this is what stops a commentator's reading being carried
    // into the prose layer labelled as revelation.
    expect(Citation.safeParse({ ...verse, rung: "transmitted" }).success).toBe(false);
  });

  it("refuses a tafsir claiming to be revelation", () => {
    expect(Citation.safeParse({ ...tafsir, rung: "revelation" }).success).toBe(false);
  });
});

describe("the source must be one we have described", () => {
  it("refuses an unregistered source", () => {
    expect(Citation.safeParse({ ...hadith, sourceSystem: "some-book-dump" }).success).toBe(false);
  });
});

/**
 * The answer language, when nobody picked one.
 *
 * MuslimTube deliberately has no language picker: a reader writing in Urdu is
 * asking to be answered in Urdu, and a picker makes them say it twice. That
 * puts the whole burden on detection, so these are the cases it has to get
 * right.
 */
describe("a request with no language takes it from the question", () => {
  const parse = (question: string) => {
    const result = AskRequest.safeParse({ question });
    if (!result.success) throw new Error(result.error.message);
    return result.data.language;
  };

  it("reads Urdu as Urdu, not Arabic", () => {
    expect(parse("کیا بھولنے سے روزہ ٹوٹ جاتا ہے؟")).toBe("ur");
  });

  it("reads Arabic as Arabic", () => {
    expect(parse("هل يبطل الصيام بالنسيان؟")).toBe("ar");
  });

  it("reads English as English", () => {
    expect(parse("does forgetting break a fast?")).toBe("en");
  });

  it("keeps an English question English when it quotes an Arabic phrase", () => {
    // The common shape: a reader asks in English about a term they know in
    // Arabic. Answering them in Arabic because of two quoted words would be a
    // worse failure than any it fixes.
    expect(parse("what does the hadith about نية mean for a missed fast?")).toBe("en");
  });

  it("falls back to English rather than refusing", () => {
    expect(parse("1933")).toBe("en");
  });

  it("still honours a language that was asked for", () => {
    const result = AskRequest.safeParse({
      question: "does forgetting break a fast?",
      language: "ur",
    });
    expect(result.success && result.data.language).toBe("ur");
  });
});
