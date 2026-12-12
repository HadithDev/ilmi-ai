/**
 * Telegram channel adapter.
 *
 * A channel is not a service. It is an inbound payload translated into an
 * `AskRequest`, and an `AskResponse` rendered back into whatever the platform
 * displays. All the reasoning is shared — forking retrieval per channel is how
 * two versions of the truth get built by accident.
 *
 * Identity follows the Muslim Tube pattern ([[adr-013-external-channel-subjects]]):
 * a Telegram user is an external subject `tg:<telegram user id>`, never an
 * Ilmi account, and every conversation query is scoped by `ownedBy`.
 *
 * Three things make this adapter different from Muslim Tube's:
 *
 * - **Telegram calls us, not a trusted server.** The webhook secret proves the
 *   request came from Telegram; it says nothing about who is typing, and a
 *   new Telegram account takes a minute. So a public bot is bounded twice: a
 *   per-user daily allowance, and a ceiling on the whole channel's daily
 *   spend. `TELEGRAM_ACCESS=allowlist` (the default) answers only listed
 *   user ids instead. See [[adr-015-telegram-public-bot]].
 * - **Answers are slow and webhooks are impatient.** Telegram retries a webhook
 *   that has not answered, so a 30-second answer sent as the webhook response
 *   arrives twice. The webhook acknowledges at once and the answer is sent
 *   afterwards through the Bot API.
 * - **Telegram renders text, not cards**, so this file renders. Messages go
 *   out as HTML, never Markdown: the answer quotes sacred text and model
 *   prose, and under Markdown one stray `_` or `*` corrupts it or makes
 *   Telegram reject the whole message. HTML has three special characters,
 *   all escaped (`toTelegramHtml`), and the only tags are the `<b>` produced
 *   from the agent's own small markup subset. A part Telegram still refuses
 *   is resent as plain text rather than dropped.
 */

import { Hono } from "hono";
import { and, desc, eq } from "drizzle-orm";
import { AnswerDepth, Language, type AskResponse, type Citation } from "@ilmi/contracts";
import type { CollectionHolding } from "@ilmi/core";
import {
  ChannelCeilingError,
  librarySummary,
  DailyLimitError,
  allowanceFor,
  assertChannelWithinCeiling,
  assertWithinDailyTokens,
  ownedBy,
  ownerColumns,
  schema,
  type ConversationOwner,
  type Database,
} from "@ilmi/core";
import { persist, resolveConversation } from "../routes/ask.ts";
import type { AppEnv } from "../app.ts";
import type { Container } from "../container.ts";

export const telegram = new Hono<AppEnv>();

/** The channel name written on every conversation this adapter opens. */
const CHANNEL = "telegram";

/**
 * Namespace for subjects from this channel.
 *
 * Telegram user ids and Muslim Tube user ids are both small integers. Without
 * the prefix, the first collision hands one person's history to the other.
 */
const SUBJECT_PREFIX = "tg:";

/** Telegram refuses a message longer than this many UTF-16 code units. */
export const TELEGRAM_MAX_MESSAGE = 4096;

/* ────────────────────────────────────────────────────────────────────────────
 * Inbound payload
 * ────────────────────────────────────────────────────────────────────────── */

/** The slice of a Telegram `Update` this adapter reads. Everything else is ignored. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number; type: string };
    from?: { id: number; is_bot?: boolean; language_code?: string };
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Authentication and authorisation — pure, and tested on their own
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Did this request come from Telegram?
 *
 * Telegram echoes the `secret_token` given to `setWebhook` in a header. It is
 * a separate value from the bot token on purpose: Telegram only accepts
 * `[A-Za-z0-9_-]` there, so the bot token (which contains a colon) cannot be
 * used — an earlier version of this file compared against it and could never
 * have authenticated a real request. Keeping them separate also means the
 * header never carries the credential that controls the bot.
 *
 * An unset secret refuses everything, the same default as every other channel.
 */
export function isFromTelegram(header: string | undefined, expected: string | undefined): boolean {
  if (!expected || !header) return false;
  return timingSafeEqual(header, expected);
}

/**
 * Parse `TELEGRAM_ALLOWED_USERS`: comma- or space-separated numeric user ids.
 *
 * Anything that is not an integer is dropped rather than failing boot, but it
 * is dropped, never interpreted — a username in this list would otherwise be
 * a rule that silently matches nobody, or worse, a rule someone thinks is
 * protecting them.
 */
export function parseAllowList(raw: string | undefined): ReadonlySet<number> {
  const ids = (raw ?? "")
    .split(/[\s,]+/)
    .filter((part) => /^\d+$/.test(part))
    .map(Number);
  return new Set(ids);
}

/**
 * Who this update is from, as a conversation owner — or why it is not served.
 *
 * `allowed` is `"everyone"` for a public bot, or the set of user ids that may
 * ask. An empty set means nobody.
 *
 * Private chats only. In a group, a question and its answer are visible to
 * everyone in it, and the allow-list would admit a whole room on one person's
 * id. Group support is a later decision, not an accident of this one.
 */
export function ownerFor(
  update: TelegramUpdate,
  allowed: ReadonlySet<number> | "everyone",
): { ok: true; owner: ConversationOwner } | { ok: false; reason: "ignore" | "not_private" | "not_allowed" } {
  const message = update.message;
  const from = message?.from;
  if (!message || !from || from.is_bot) return { ok: false, reason: "ignore" };
  if (message.chat.type !== "private") return { ok: false, reason: "not_private" };
  if (allowed !== "everyone" && !allowed.has(from.id)) return { ok: false, reason: "not_allowed" };
  return { ok: true, owner: { kind: "external", subject: `${SUBJECT_PREFIX}${from.id}` } };
}

/** Constant-time comparison, so a guessed secret learns nothing from timing. */
function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let mismatch = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    mismatch |= (left[i] ?? 0) ^ (right[i % right.length] ?? 0);
  }
  return mismatch === 0;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Commands
 * ────────────────────────────────────────────────────────────────────────── */

export type Command =
  | { kind: "help" }
  | { kind: "new" }
  | { kind: "usage" }
  | { kind: "sources" }
  | { kind: "lang"; language: Language | null }
  | { kind: "depth"; depth: AnswerDepth; text: string }
  | { kind: "unknown"; name: string }
  | { kind: "question"; text: string };

/**
 * Read a message as a command or a question.
 *
 * `/cmd@BotName` is how Telegram addresses a command to a specific bot, so the
 * suffix is stripped. Anything not starting with `/` is a question, including
 * an Arabic-script message that happens to contain one later on.
 */
export function parseCommand(text: string): Command {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return { kind: "question", text: trimmed };

  const [head = "", ...rest] = trimmed.split(/\s+/);
  const name = head.slice(1).split("@")[0]?.toLowerCase() ?? "";
  switch (name) {
    case "start":
    case "help":
      return { kind: "help" };
    case "new":
      return { kind: "new" };
    case "usage":
      return { kind: "usage" };
    case "sources":
    case "library":
      return { kind: "sources" };
    case "lang": {
      const parsed = Language.safeParse(rest[0]?.toLowerCase());
      return { kind: "lang", language: parsed.success ? parsed.data : null };
    }
    // Alone, these set the length for the conversation. Followed by a
    // question, they answer that one question at that length.
    case "concise":
    case "short":
    case "brief":
      return { kind: "depth", depth: "concise", text: rest.join(" ") };
    case "detailed":
    case "detail":
    case "long":
      return { kind: "depth", depth: "detailed", text: rest.join(" ") };
    default:
      return { kind: "unknown", name };
  }
}

/**
 * Best-effort language from Telegram's client locale, for a first question.
 *
 * A hint, not a decision — `/lang` overrides it, and the choice then sticks to
 * the conversation. Defaults to English rather than guessing from the text,
 * because telling Urdu from Arabic on a short question is unreliable and
 * answering in the wrong one is worse than answering in a lingua franca.
 */
export function languageFrom(languageCode: string | undefined): Language {
  const parsed = Language.safeParse(languageCode?.slice(0, 2));
  return parsed.success ? parsed.data : "en";
}

/* ────────────────────────────────────────────────────────────────────────────
 * Rendering
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * One line per source, for a channel with no cards.
 *
 * A bare grade is never printed. Upstream's grade column is an importer
 * default on virtually every row, so "(sahih)" alone asserts the strongest
 * word in the vocabulary about evidence nobody graded — and Telegram has no
 * room for a tooltip to walk it back.
 *
 * Tafsir always names its edition, and its author where known: an
 * unattributed interpretation reads as a claim about what Islam says. An
 * unreviewed import says so, because "Ibn Kathir holds" and "a passage we
 * have checked says" are different claims.
 */
export function describeCitation(citation: Citation): string {
  switch (citation.kind) {
    case "hadith":
      return citation.gradeAssessed
        ? `${citation.reference} (${citation.grade})`
        : `${citation.reference} (grading not independently assessed)`;
    case "verse":
      return `Qur'an ${citation.verseKey}`;
    case "tafsir": {
      const by = citation.edition.author ? `${citation.edition.name}, ${citation.edition.author}` : citation.edition.name;
      const review = citation.reviewState === "imported" ? " (imported, not yet reviewed)" : "";
      return `${by} on ${citation.verseKey}${review}`;
    }
  }
}

/**
 * Where the answer came from, as its first line.
 *
 * Always present on an answer that could be mistaken for a sourced one, so a
 * reader never has to infer from the absence of references that nothing was
 * cited. Small talk gets none: "Wa alaikum assalam" needs no provenance.
 */
export function answerLabel(response: AskResponse): string | null {
  const { route, grounded } = provenance(response);
  if (route === "chat") return null;
  if (route === "general") return "General answer, not from Ilmi's verified sources";
  if (!grounded) return "No verified source found";
  const n = response.citations.length;
  const hadithOnly = response.citations.every((c) => c.kind === "hadith");
  // "hadith" is its own plural in English usage here.
  const noun = hadithOnly ? "verified hadith" : n === 1 ? "verified source" : "verified sources";
  return `Answered from ${n} ${noun}`;
}

/**
 * The whole answer, in the agent's markup subset (`**bold**`, `## `, `- `).
 *
 * `send` turns that into Telegram HTML. Kept as text here so it can be tested
 * and split without caring about tags.
 *
 * References are numbered from 1 in citation order, which is the numbering
 * the agent's "[1]" markers use — so the marker in the prose and the line
 * below point at the same thing. They are built from the citations, never
 * from anything the model wrote, so they can only name what was retrieved.
 */
/**
 * Route and grounding, read defensively: a response built before the router
 * existed has neither, and is an evidence answer grounded in its citations.
 */
function provenance(response: AskResponse) {
  return {
    route: response.route ?? "evidence",
    grounded: response.grounded ?? response.citations.length > 0,
  };
}

export function renderAnswer(response: AskResponse): string {
  const { route, grounded } = provenance(response);
  const lines: string[] = [];
  const label = answerLabel(response);
  if (label) lines.push(`**${label}**`, "");
  lines.push(response.answer.trim());

  if (response.citations.length > 0) {
    lines.push("", "**References**");
    response.citations.forEach((citation, index) => {
      lines.push(`[${index + 1}] ${describeCitation(citation)}`);
    });
  }

  if (route === "evidence" && grounded && response.sufficiency === "partial") {
    lines.push("", "Note: the verified sources Ilmi holds only partly cover this question.");
  }

  // Never omitted on anything that could carry religious content. Small talk
  // is the one exception: a disclaimer under "you're welcome" teaches people
  // to stop reading it.
  if (route !== "chat") {
    lines.push("", "This is religious context, not a fatwa. For a binding ruling, consult a qualified scholar.");
  }

  return lines.join("\n");
}

/**
 * The agent's markup subset as Telegram HTML.
 *
 * Escape first, then add tags, so nothing the model or a source wrote can
 * become markup. Only `<b>` is produced: headings and bold both become bold,
 * since Telegram has no heading, and list dashes become bullets.
 */
export function toTelegramHtml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return escaped
    .split("\n")
    .map((line) => {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      if (heading) return `<b>${heading[1]!.replace(/\*\*/g, "")}</b>`;
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      const body = bullet ? `• ${bullet[1]}` : line;
      // Paired only within a line. An unpaired `**` stays as text rather than
      // opening a tag that never closes, which Telegram would refuse.
      return body.replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>");
    })
    .join("\n");
}

/** Plain text for the fallback: markup removed, nothing escaped. */
export function toPlainText(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s+/, "").replace(/^\s*[-*]\s+/, "• ").replace(/\*\*/g, ""))
    .join("\n");
}

/**
 * Split text into Telegram-sized messages.
 *
 * Breaks at a paragraph, then a line, then a space, and only mid-word when a
 * single word is longer than a whole message. A hard cut every 4096 characters
 * would split a quoted hadith mid-sentence, and a reader cannot tell a cut
 * quotation from a complete one.
 */
export function splitMessage(text: string, limit = TELEGRAM_MAX_MESSAGE): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf("\n\n");
    if (cut < limit / 2) cut = window.lastIndexOf("\n");
    if (cut < limit / 2) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}

/**
 * What Ilmi answers from, counted live.
 *
 * Never hardcoded: the corpus grows a book at a time, and a stale number here
 * is a claim about evidence that is no longer true. Searchable is shown beside
 * held because a narration without vectors is present and cannot be found —
 * reporting only the total would promise more than an answer can draw on.
 *
 * Qur'an and tafsir are named as not searched, because the retriever reads
 * only hadith vectors today (see [[known-issues]]). Leaving them out would let
 * a reader assume a verse they did not get was simply not relevant.
 */
export function renderSources(collections: CollectionHolding[]): string {
  const n = (x: number) => x.toLocaleString("en");
  if (collections.length === 0) {
    return "Ilmi holds no hadith yet, so it cannot answer from verified sources. Please check back later.";
  }
  const lines = ["Ilmi answers only from these verified hadith collections (live count):", ""];
  let hadith = 0;
  let searchable = 0;
  let translations = 0;
  for (const c of collections) {
    hadith += c.hadithCount;
    searchable += c.enrichedCount;
    translations += c.translationCount;
    lines.push(
      `${c.name}: ${n(c.hadithCount)} hadith, ${n(c.enrichedCount)} searchable`,
      `  Arabic ${n(c.byLanguage.ar)} · English ${n(c.byLanguage.en)} · Urdu ${n(c.byLanguage.ur)} · ${n(c.chapterCount)} chapters`,
    );
  }
  lines.push(
    "",
    `Total: ${n(collections.length)} books, ${n(hadith)} hadith (${n(searchable)} searchable), ${n(translations)} verified translations.`,
    "",
    "Every hadith here was verified in the Hadith Translation pipeline before it reached Ilmi. Qur'an and tafsir are not searched yet, so answers cite hadith only.",
  );
  return lines.join("\n");
}

const HELP = [
  "Assalamu alaikum. Ask me a question and I will answer from the verified hadith, Qur'an and tafsir that Ilmi holds, with the sources listed underneath.",
  "",
  "Commands",
  "/new  start a fresh conversation",
  "/lang en|ur|ar  answer in English, Urdu or Arabic",
  "/concise  short answers (the default)",
  "/detailed  longer answers that read more hadith. Put a question after it to get just that one in detail.",
  "/sources  exactly which books and how many hadith I answer from",
  "/usage  how much of today's allowance is left",
  "",
  "I remember the last few messages, so you can ask follow-ups. /new clears that.",
  "This is religious context, not a fatwa.",
].join("\n");

/* ────────────────────────────────────────────────────────────────────────────
 * Bot API
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Call a Bot API method.
 *
 * The token is part of the URL, so a failure is logged with the method name
 * and Telegram's description, never with the URL.
 */
async function callTelegram(token: string, method: string, body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { description?: string } | null;
    throw new Error(`Telegram ${method} failed: ${response.status} ${detail?.description ?? ""}`.trim());
  }
}

/**
 * Room left for escaping when splitting. Text is split BEFORE it becomes HTML,
 * so a split can never land inside a tag; `&` grows to five characters, so the
 * plain part needs headroom to stay under Telegram's limit once escaped.
 */
const SPLIT_AT = 3_500;

async function send(token: string, chatId: number, text: string): Promise<void> {
  for (const part of splitMessage(text, SPLIT_AT)) {
    // Sequential, not parallel: Telegram does not guarantee order between
    // concurrent sends, and a source list arriving above its answer is wrong.
    const html = toTelegramHtml(part);
    try {
      if (html.length > TELEGRAM_MAX_MESSAGE) throw new Error("too long once escaped");
      await callTelegram(token, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" });
    } catch {
      // A refused part is resent plain rather than lost: an answer missing its
      // middle paragraph, or its references, is worse than one without bold.
      await callTelegram(token, "sendMessage", { chat_id: chatId, text: toPlainText(part).slice(0, TELEGRAM_MAX_MESSAGE) });
    }
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Conversations
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * This subject's current Telegram conversation, if any.
 *
 * A chat has no conversation picker, so "the current one" is the most
 * recently active. Scoped by `ownedBy` like every other conversation query.
 */
async function currentConversation(
  db: Database,
  owner: ConversationOwner,
): Promise<{ id: string; language: string; depth: string | null } | undefined> {
  const [row] = await db
    .select({
      id: schema.conversations.id,
      language: schema.conversations.language,
      depth: schema.conversations.depth,
    })
    .from(schema.conversations)
    .where(and(ownedBy(owner), eq(schema.conversations.channel, CHANNEL)))
    .orderBy(desc(schema.conversations.updatedAt))
    .limit(1);
  return row;
}

/**
 * Open a fresh conversation now, so it becomes the current one.
 *
 * This is also where a `/lang` choice is remembered: the conversation's
 * language column outlives a restart, which an in-memory preference would not.
 */
async function openConversation(
  db: Database,
  owner: ConversationOwner,
  language: Language,
  depth: AnswerDepth | null = null,
): Promise<void> {
  await db.insert(schema.conversations).values({ channel: CHANNEL, language, depth, ...ownerColumns(owner) });
}

/** The conversation's remembered depth, or the default. */
function depthOf(current: { depth: string | null } | undefined): AnswerDepth {
  const parsed = AnswerDepth.safeParse(current?.depth);
  return parsed.success ? parsed.data : "concise";
}

/* ────────────────────────────────────────────────────────────────────────────
 * Handling one update
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Answer one question and send it.
 *
 * `depth` is a one-off override from "/detailed <question>"; otherwise the
 * conversation's remembered depth applies.
 */
async function answerQuestion(
  container: Container,
  owner: ConversationOwner,
  chatId: number,
  message: NonNullable<TelegramUpdate["message"]>,
  text: string,
  depth: AnswerDepth | null,
): Promise<void> {
  const { agent, db, env } = container;
  const token = env.TELEGRAM_BOT_TOKEN!;
  if (text.length > 4000) {
    return await send(token, chatId, "That is too long for one question. Please keep it under 4,000 characters.");
  }
  await assertWithinDailyTokens(db, owner, env.TELEGRAM_DAILY_TOKENS);
  await assertChannelWithinCeiling(db, CHANNEL, env.TELEGRAM_CHANNEL_DAILY_TOKENS);

  // Telegram clears "typing…" after five seconds, so it is refreshed while
  // the answer is being written rather than going quiet halfway through.
  const typing = () => callTelegram(token, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  void typing();
  const timer = setInterval(typing, 4_500);

  try {
    const current = await currentConversation(db, owner);
    const stored = Language.safeParse(current?.language);
    const request = {
      question: text,
      language: stored.success ? stored.data : languageFrom(message.from?.language_code),
      mode: "explain" as const,
      depth: depth ?? depthOf(current),
      conversationId: current?.id,
    };
    const conversationId = await resolveConversation(db, owner, request, CHANNEL);
    const response = await agent.answer(request, conversationId);
    await persist(db, conversationId, request.question, response);
    await send(token, chatId, renderAnswer(response));
  } finally {
    clearInterval(timer);
  }
}

/**
 * Do whatever this update asks, and reply.
 *
 * Runs after the webhook has already answered, so nothing here can turn into
 * an HTTP status: every failure is reported to the chat and logged.
 */
async function handle(container: Container, update: TelegramUpdate): Promise<void> {
  const { agent, db, env } = container;
  const token = env.TELEGRAM_BOT_TOKEN;
  const message = update.message;
  if (!token || !message?.text) return;
  const chatId = message.chat.id;

  const who = ownerFor(
    update,
    env.TELEGRAM_ACCESS === "public" ? "everyone" : parseAllowList(env.TELEGRAM_ALLOWED_USERS),
  );
  if (!who.ok) {
    if (who.reason === "not_allowed") {
      // The id is echoed so the operator can add themselves without digging
      // through logs. It costs no tokens and tells a stranger nothing.
      await send(
        token,
        chatId,
        `This bot is private. If you run it, add ${message.from?.id} to TELEGRAM_ALLOWED_USERS.`,
      );
    } else if (who.reason === "not_private") {
      await send(token, chatId, "I only answer in a private chat.");
    }
    return;
  }
  const owner = who.owner;
  const command = parseCommand(message.text);

  try {
    switch (command.kind) {
      case "help":
        return await send(token, chatId, HELP);

      case "unknown":
        return await send(token, chatId, `I don't know /${command.name}.\n\n${HELP}`);

      case "sources":
        return await send(token, chatId, renderSources(await librarySummary(db)));

      case "usage": {
        const allowance = await allowanceFor(db, owner, env.TELEGRAM_DAILY_TOKENS);
        return await send(
          token,
          chatId,
          `Used ${allowance.used.toLocaleString("en")} of ${allowance.limit.toLocaleString("en")} tokens today. ` +
            `Renews ${allowance.resetsAt.toISOString().replace("T", " ").slice(0, 16)} UTC.`,
        );
      }

      case "new": {
        const current = await currentConversation(db, owner);
        const language = Language.safeParse(current?.language);
        await openConversation(
          db,
          owner,
          language.success ? language.data : languageFrom(message.from?.language_code),
          current?.depth ? depthOf(current) : null,
        );
        return await send(token, chatId, "Started a new conversation. Ask away.");
      }

      case "lang": {
        if (!command.language) return await send(token, chatId, "Use /lang en, /lang ur or /lang ar.");
        const current = await currentConversation(db, owner);
        await openConversation(db, owner, command.language, current?.depth ? depthOf(current) : null);
        const names: Record<Language, string> = { en: "English", ur: "Urdu", ar: "Arabic" };
        return await send(token, chatId, `I'll answer in ${names[command.language]} from now on.`);
      }

      case "depth": {
        if (!command.text) {
          // Remembered on the conversation, like the language: it outlives a
          // restart and a deploy, which an in-memory preference would not.
          const current = await currentConversation(db, owner);
          if (current) {
            await db
              .update(schema.conversations)
              .set({ depth: command.depth })
              .where(and(eq(schema.conversations.id, current.id), ownedBy(owner)));
          } else {
            await openConversation(db, owner, languageFrom(message.from?.language_code), command.depth);
          }
          return await send(
            token,
            chatId,
            command.depth === "detailed"
              ? "I'll give detailed answers from now on. /concise switches back."
              : "I'll keep answers short from now on. /detailed for longer ones.",
          );
        }
        return await answerQuestion(container, owner, chatId, message, command.text, command.depth);
      }

      case "question":
        return await answerQuestion(container, owner, chatId, message, command.text, null);
    }
  } catch (error) {
    if (error instanceof DailyLimitError || error instanceof ChannelCeilingError) {
      await send(token, chatId, error.message).catch(() => {});
      return;
    }
    console.error(
      JSON.stringify({
        level: "error",
        message: "telegram update failed",
        updateId: update.update_id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    // A provider refusing for credit is not something retrying fixes, and
    // "try again" sends people round a loop. Said plainly instead.
    const detail = error instanceof Error ? error.message : "";
    const reply = /HTTP 402|credits/i.test(detail)
      ? "Ilmi can't answer right now because its model account needs topping up. The team has been alerted; please try again later."
      : "Sorry, something went wrong answering that. Please try again.";
    await send(token, chatId, reply).catch(() => {});
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Webhook
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Update ids already accepted, so a Telegram retry is not answered twice.
 *
 * In memory and per task, so a retry landing on a different task during a
 * deploy can still be answered twice. Acknowledging immediately makes retries
 * rare in the first place; this only catches the ones that slip through.
 */
const seen = new Set<number>();
const SEEN_LIMIT = 1000;

export function firstSighting(updateId: number): boolean {
  if (seen.has(updateId)) return false;
  seen.add(updateId);
  if (seen.size > SEEN_LIMIT) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

telegram.post("/webhook", async (c) => {
  const container = c.get("container");
  const { env } = container;

  // The secret proves Telegram sent this. Without it, anyone who learns the
  // URL can post updates as any user id they like, allow-list included.
  if (!env.TELEGRAM_BOT_TOKEN || !isFromTelegram(c.req.header("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET)) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const update = (await c.req.json().catch(() => null)) as TelegramUpdate | null;
  if (!update || typeof update.update_id !== "number") return c.json({ ok: true });

  // Acknowledge first, answer afterwards. An answer takes longer than
  // Telegram waits, and an unanswered webhook is retried — which would mean
  // the same question answered, and paid for, twice.
  if (firstSighting(update.update_id)) {
    void handle(container, update);
  }
  return c.json({ ok: true });
});
