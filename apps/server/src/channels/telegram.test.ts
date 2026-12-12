/**
 * The Telegram channel's pure parts.
 *
 * The gates are tested exhaustively because a mistake in them is not a broken
 * feature: it is a stranger spending the token budget, or one user reading
 * another's conversations. The renderer is tested because it carries product
 * rules — no bare grade, tafsir always attributed, the disclaimer always on.
 */

import { describe, expect, test } from "bun:test";
import type { AskResponse, Citation } from "@ilmi/contracts";
import {
  TELEGRAM_MAX_MESSAGE,
  describeCitation,
  firstSighting,
  isFromTelegram,
  languageFrom,
  ownerFor,
  parseAllowList,
  parseCommand,
  renderAnswer,
  toPlainText,
  toTelegramHtml,
  renderSources,
  splitMessage,
  type TelegramUpdate,
} from "./telegram.ts";

const update = (overrides: Partial<NonNullable<TelegramUpdate["message"]>> = {}): TelegramUpdate => ({
  update_id: 1,
  message: { text: "hello", chat: { id: 10, type: "private" }, from: { id: 42 }, ...overrides },
});

describe("isFromTelegram", () => {
  test("accepts the configured secret", () => {
    expect(isFromTelegram("abc_DEF-123", "abc_DEF-123")).toBe(true);
  });
  test("refuses everything when no secret is configured", () => {
    expect(isFromTelegram("anything", undefined)).toBe(false);
    expect(isFromTelegram("", "")).toBe(false);
  });
  test("refuses a missing, wrong, or prefix secret", () => {
    expect(isFromTelegram(undefined, "secret")).toBe(false);
    expect(isFromTelegram("secre", "secret")).toBe(false);
    expect(isFromTelegram("secretx", "secret")).toBe(false);
  });
});

describe("parseAllowList", () => {
  test("reads comma and space separated ids", () => {
    expect([...parseAllowList("1, 2 3,,4")]).toEqual([1, 2, 3, 4]);
  });
  test("drops anything that is not a numeric id rather than guessing", () => {
    expect([...parseAllowList("@ahmad,12a,-5,7")]).toEqual([7]);
  });
  test("is empty, meaning nobody, when unset", () => {
    expect(parseAllowList(undefined).size).toBe(0);
    expect(parseAllowList("").size).toBe(0);
  });
});

describe("ownerFor", () => {
  const allowed = new Set([42]);

  test("namespaces an allowed user as a tg: subject", () => {
    expect(ownerFor(update(), allowed)).toEqual({ ok: true, owner: { kind: "external", subject: "tg:42" } });
  });
  test("refuses a user not on the list", () => {
    expect(ownerFor(update({ from: { id: 7 } }), allowed)).toEqual({ ok: false, reason: "not_allowed" });
  });
  test("answers anyone in a private chat when public", () => {
    expect(ownerFor(update({ from: { id: 7 } }), "everyone")).toEqual({
      ok: true,
      owner: { kind: "external", subject: "tg:7" },
    });
    expect(ownerFor(update({ chat: { id: -1, type: "group" } }), "everyone").ok).toBe(false);
  });
  test("refuses everyone when the list is empty", () => {
    expect(ownerFor(update(), new Set())).toEqual({ ok: false, reason: "not_allowed" });
  });
  test("refuses groups even for an allowed user", () => {
    expect(ownerFor(update({ chat: { id: -1, type: "group" } }), allowed)).toEqual({ ok: false, reason: "not_private" });
  });
  test("ignores bots and updates with no sender", () => {
    expect(ownerFor(update({ from: { id: 42, is_bot: true } }), allowed).ok).toBe(false);
    expect(ownerFor({ update_id: 2 }, allowed)).toEqual({ ok: false, reason: "ignore" });
  });
});

describe("parseCommand", () => {
  test("treats plain text as a question", () => {
    expect(parseCommand("  is music allowed? ")).toEqual({ kind: "question", text: "is music allowed?" });
  });
  test("reads commands, including ones addressed to the bot by name", () => {
    expect(parseCommand("/start")).toEqual({ kind: "help" });
    expect(parseCommand("/new@IlmiBot")).toEqual({ kind: "new" });
    expect(parseCommand("/usage")).toEqual({ kind: "usage" });
    expect(parseCommand("/sources")).toEqual({ kind: "sources" });
    expect(parseCommand("/lang UR")).toEqual({ kind: "lang", language: "ur" });
    expect(parseCommand("/lang fr")).toEqual({ kind: "lang", language: null });
    expect(parseCommand("/foo")).toEqual({ kind: "unknown", name: "foo" });
  });
});

describe("languageFrom", () => {
  test("uses a supported locale and falls back to English", () => {
    expect(languageFrom("ur-PK")).toBe("ur");
    expect(languageFrom("de")).toBe("en");
    expect(languageFrom(undefined)).toBe("en");
  });
});

describe("rendering", () => {
  const hadith = (gradeAssessed: boolean) =>
    ({ kind: "hadith", reference: "Sahih al-Bukhari 1", grade: "sahih", gradeAssessed }) as unknown as Citation;
  const tafsir = (author?: string) =>
    ({
      kind: "tafsir",
      verseKey: "4:34",
      edition: { name: "Tafsir Ibn Kathir", author, language: "en" },
      reviewState: "imported",
    }) as unknown as Citation;

  test("never prints a bare grade nobody assessed", () => {
    expect(describeCitation(hadith(false))).toBe("Sahih al-Bukhari 1 (grading not independently assessed)");
    expect(describeCitation(hadith(true))).toBe("Sahih al-Bukhari 1 (sahih)");
  });

  test("always names the tafsir edition and says when it is unreviewed", () => {
    expect(describeCitation(tafsir("Ibn Kathir"))).toBe(
      "Tafsir Ibn Kathir, Ibn Kathir on 4:34 (imported, not yet reviewed)",
    );
    expect(describeCitation(tafsir())).toBe("Tafsir Ibn Kathir on 4:34 (imported, not yet reviewed)");
  });

  test("numbers sources to match [n] markers and always carries the disclaimer", () => {
    const response = {
      answer: "It is reported that [1].",
      citations: [hadith(false), { kind: "verse", verseKey: "2:183" } as unknown as Citation],
      sufficiency: "partial",
    } as unknown as AskResponse;
    const text = renderAnswer(response);
    expect(text).toContain("[1] Sahih al-Bukhari 1");
    expect(text).toContain("[2] Qur'an 2:183");
    expect(text).toContain("only partly cover");
    expect(text).toContain("not a fatwa");
  });
});

describe("splitMessage", () => {
  test("leaves a short message alone", () => {
    expect(splitMessage("short")).toEqual(["short"]);
  });
  test("keeps every part within Telegram's limit and loses nothing", () => {
    const text = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ") + "\n\n" + "x".repeat(5000);
    const parts = splitMessage(text);
    expect(parts.every((p) => p.length <= TELEGRAM_MAX_MESSAGE)).toBe(true);
    expect(parts.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
  });
  test("breaks at a paragraph rather than mid-sentence when it can", () => {
    const parts = splitMessage(`${"a ".repeat(30)}\n\n${"b ".repeat(30)}`, 80);
    expect(parts[0]?.endsWith("a")).toBe(true);
    expect(parts[1]?.startsWith("b")).toBe(true);
  });
});

describe("firstSighting", () => {
  test("answers a retried update only once", () => {
    expect(firstSighting(9_000_001)).toBe(true);
    expect(firstSighting(9_000_001)).toBe(false);
  });
});

describe("renderSources", () => {
  test("counts each book and the total, and says what is not searched", () => {
    const text = renderSources([
      { name: "Sahih al-Bukhari", hadithCount: 7563, translationCount: 15000, enrichedCount: 7000,
        byLanguage: { ar: 7563, en: 7400, ur: 37 }, chapterCount: 97, lastUpdatedAt: null },
      { name: "Sunan an-Nasa'i", hadithCount: 100, translationCount: 200, enrichedCount: 0,
        byLanguage: { ar: 100, en: 100, ur: 0 }, chapterCount: 5, lastUpdatedAt: null },
    ]);
    expect(text).toContain("Sahih al-Bukhari: 7,563 hadith, 7,000 searchable");
    expect(text).toContain("Total: 2 books, 7,663 hadith (7,000 searchable), 15,200 verified translations.");
    expect(text).toContain("Qur'an and tafsir are not searched yet");
  });
  test("admits an empty corpus rather than printing zeros", () => {
    expect(renderSources([])).toContain("holds no hadith yet");
  });
});

describe("answer shape (adr-017)", () => {
  const cite = { kind: "hadith", reference: "Sahih al-Bukhari 1", grade: "sahih", gradeAssessed: false } as unknown as Citation;
  const base = { answer: "Body [1].", citations: [cite], sufficiency: "sufficient", route: "evidence", grounded: true };

  test("a sourced answer opens with where it came from and ends with references", () => {
    const text = renderAnswer(base as unknown as AskResponse);
    expect(text.startsWith("**Answered from 1 verified hadith**")).toBe(true);
    expect(text.indexOf("**References**")).toBeGreaterThan(text.indexOf("Body"));
    expect(text).toContain("not a fatwa");
  });

  test("a general answer is labelled unsourced and still carries the disclaimer", () => {
    const text = renderAnswer({ ...base, citations: [], route: "general", grounded: false, sufficiency: "none" } as unknown as AskResponse);
    expect(text).toContain("General answer, not from Ilmi's verified sources");
    expect(text).not.toContain("References");
    expect(text).toContain("not a fatwa");
  });

  test("small talk gets no label and no disclaimer", () => {
    const text = renderAnswer({ ...base, answer: "Wa alaikum assalam.", citations: [], route: "chat", grounded: false, sufficiency: "none" } as unknown as AskResponse);
    expect(text).toBe("Wa alaikum assalam.");
  });

  test("HTML output escapes everything before adding the only tag it makes", () => {
    expect(toTelegramHtml("a < b & **c** > d")).toBe("a &lt; b &amp; <b>c</b> &gt; d");
    expect(toTelegramHtml("## What it says\n- one\n- two")).toBe("<b>What it says</b>\n• one\n• two");
    // An unpaired marker stays text rather than opening a tag that never closes.
    expect(toTelegramHtml("**open")).toBe("**open");
    expect(toPlainText("## H\n- x **y**")).toBe("H\n• x y");
  });

  test("/detailed alone sets the length; with a question it answers that one", () => {
    expect(parseCommand("/detailed")).toEqual({ kind: "depth", depth: "detailed", text: "" });
    expect(parseCommand("/detailed what breaks wudu?")).toEqual({
      kind: "depth",
      depth: "detailed",
      text: "what breaks wudu?",
    });
    expect(parseCommand("/concise")).toEqual({ kind: "depth", depth: "concise", text: "" });
  });
});
