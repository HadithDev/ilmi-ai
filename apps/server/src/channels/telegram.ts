/**
 * Telegram channel adapter.
 *
 * A channel is not a service. It is an inbound payload translated into an
 * `AskRequest`, and an `AskResponse` rendered back into whatever the platform
 * displays. All the reasoning is shared — forking retrieval per channel is how
 * two versions of the truth get built by accident.
 *
 * Adding WhatsApp later means a sibling file, not a new deployable.
 */

import { Hono } from "hono";
import { Language, type AskResponse,
  type Citation } from "@ilmi/contracts";
import type { AppEnv } from "../app.ts";

export const telegram = new Hono<AppEnv>();

/**
 * Render an answer for a text-only surface.
 *
 * Telegram has no source cards, so citations become a compact reference list
 * beneath the prose. The grade is always shown — on every channel, an answer
 * that hides what it is built on is indistinguishable from one with no basis.
 */
/**
 * One line per source, for a channel with no cards.
 *
 * A bare grade is never printed. Upstream's grade column is an importer
 * default on virtually every row, so "(sahih)" alone asserts the strongest
 * word in the vocabulary about evidence nobody graded — and Telegram has no
 * room for a tooltip to walk it back.
 *
 * Tafsir always names its edition: an unattributed interpretation reads as a
 * claim about what Islam says.
 */
function describeCitation(citation: Citation): string {
  switch (citation.kind) {
    case "hadith":
      return citation.gradeAssessed
        ? `${citation.reference} (${citation.grade})`
        : `${citation.reference} (grading not independently assessed)`;
    case "verse":
      return `Qur'an ${citation.verseKey}`;
    case "tafsir":
      return `${citation.edition.name} on ${citation.verseKey}`;
  }
}

function render(response: AskResponse): string {
  const lines = [response.answer];

  if (response.citations.length > 0) {
    lines.push("", "—— Sources ——");
    for (const citation of response.citations) {
      lines.push(`• ${describeCitation(citation)}`);
    }
  }

  if (response.sufficiency !== "sufficient") {
    lines.push("", "Note: the verified corpus only partly covers this question.");
  }

  // Never omitted. This is a product rule, not formatting.
  lines.push("", "This is religious context, not a fatwa. For a binding ruling, consult a qualified scholar.");

  return lines.join("\n");
}

/**
 * Best-effort language detection from Telegram's client locale.
 *
 * A hint, not a decision — the user can override it in-chat. Defaults to
 * English rather than guessing from the message text, because misdetecting
 * script on a short question is common and answering in the wrong language is
 * worse than answering in a lingua franca.
 */
function languageFrom(languageCode: string | undefined): Language {
  const parsed = Language.safeParse(languageCode?.slice(0, 2));
  return parsed.success ? parsed.data : "en";
}

telegram.post("/webhook", async (c) => {
  const { agent, env } = c.get("container");

  // Telegram signs webhooks with a caller-chosen secret echoed in this header.
  // Without the check, anyone who learns the URL can post messages as a user.
  const secret = c.req.header("x-telegram-bot-api-secret-token");
  if (!env.TELEGRAM_BOT_TOKEN || secret !== env.TELEGRAM_BOT_TOKEN) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const update = (await c.req.json()) as {
    message?: { text?: string; chat: { id: number }; from?: { language_code?: string } };
  };

  const text = update.message?.text?.trim();
  if (!text) {
    // Non-text updates (stickers, joins, edits) are acknowledged and ignored.
    // Returning 200 stops Telegram retrying something we will never handle.
    return c.json({ ok: true });
  }

  const response = await agent.answer(
    { question: text, language: languageFrom(update.message?.from?.language_code), mode: "explain" },
    crypto.randomUUID(),
  );

  return c.json({
    method: "sendMessage",
    chat_id: update.message?.chat.id,
    text: render(response),
  });
});
