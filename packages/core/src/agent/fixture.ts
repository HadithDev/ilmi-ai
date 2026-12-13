/**
 * Development fixture agent.
 *
 * Retrieval and generation are not built — the gold set gates them. Without
 * something here, the entire interface is unusable and nobody can review the
 * conversation flow, the streaming behaviour or the evidence layout until the
 * hardest part of the system is finished.
 *
 * So this returns a fixed, realistic answer with real citations, streamed at a
 * plausible cadence.
 *
 * ┌─ Two safeguards, because a canned answer to a religious question is       ┐
 * │ exactly the kind of thing that must never reach a user:                   │
 * │                                                                          │
 * │  1. `createFixtureAgent` throws if NODE_ENV is production.               │
 * │  2. Every answer it returns opens by saying it is a fixture.             │
 * └──────────────────────────────────────────────────────────────────────────┘
 */

import type {
  AskRequest,
  AskResponse,
  AskStreamEvent,
  Citation,
  HadithCitation,
} from "@ilmi/contracts";
import type { Agent } from "./types.ts";

// Plain text, no markdown. `AnswerProse` renders prose rather than markup —
// deliberately, since the model's output is grounded text with reference
// markers, not a document format — so asterisks here would render literally.
const FIXTURE_NOTICE =
  "Development fixture — retrieval is not built yet, so this answer is canned " +
  "rather than derived from the corpus. The citations shown are real narrations, " +
  "included to exercise the interface.\n\n";

const CITATIONS: Citation[] = [
  {
    kind: "hadith",
    rung: "transmitted",
    sourceSystem: "hadith-translation",
    hadithId: "bukhari-1933" as HadithCitation["hadithId"],
    reference: "Sahih Bukhari 1933" as HadithCitation["reference"],
    collection: "Sahih Bukhari",
    grade: "sahih",
    // Both required by the contract, and both deliberately pessimistic:
    // upstream's grade column is an importer default on ~all rows, and most of
    // the corpus has no human signer. A fixture that claimed otherwise would
    // exercise a state the real corpus cannot produce.
    gradeAssessed: false,
    verification: "ai_checked",
    text: {
      ar: "مَنْ نَسِيَ وَهُوَ صَائِمٌ فَأَكَلَ أَوْ شَرِبَ فَلْيُتِمَّ صَوْمَهُ، فَإِنَّمَا أَطْعَمَهُ اللَّهُ وَسَقَاهُ",
      ur: "جو شخص روزے کی حالت میں بھول کر کھا پی لے تو اسے چاہیے کہ اپنا روزہ پورا کرے، کیونکہ اسے اللہ نے کھلایا اور پلایا ہے۔",
      en: "Whoever forgets that he is fasting and eats or drinks should complete his fast, for it was Allah who fed him and gave him drink.",
    },
    usedFor: "the forgetfulness exception",
  },
  {
    kind: "hadith",
    rung: "transmitted",
    sourceSystem: "hadith-translation",
    hadithId: "muslim-1155" as HadithCitation["hadithId"],
    reference: "Sahih Muslim 1155" as HadithCitation["reference"],
    collection: "Sahih Muslim",
    grade: "sahih",
    // Both required by the contract, and both deliberately pessimistic:
    // upstream's grade column is an importer default on ~all rows, and most of
    // the corpus has no human signer. A fixture that claimed otherwise would
    // exercise a state the real corpus cannot produce.
    gradeAssessed: false,
    verification: "ai_checked",
    text: {
      ar: "إِذَا نَسِيَ فَأَكَلَ وَشَرِبَ فَلْيُتِمَّ صَوْمَهُ",
      en: "If he forgets and eats and drinks, let him complete his fast.",
    },
    usedFor: "corroborating narration",
  },
];

const BODY =
  "The verified narrations address this directly. Eating or drinking out of " +
  "forgetfulness while fasting does not invalidate the fast, and the person is " +
  "instructed to complete the day as normal. A parallel narration in another " +
  "collection records the same ruling in shorter form.\n\n" +
  "The reasoning given in the text itself is notable: the act is attributed to " +
  "divine provision rather than to the person's own choice, which is why it falls " +
  "outside the ordinary nullifiers of fasting.\n\n" +
  "This is the general position the evidence supports. Circumstances vary, and a " +
  "qualified scholar is the right person to consult for a binding ruling on your " +
  "specific case.";

function build(request: AskRequest, conversationId: string): AskResponse {
  return {
    conversationId,
    answer: FIXTURE_NOTICE + BODY,
    language: request.language,
    mode: request.mode,
    depth: request.depth,
    route: "evidence",
    grounded: true,
    citations: CITATIONS,
    traversal: [
      { from: "concept:fast-nullifiers", edge: "ABOUT", to: "bukhari-1934", status: "derived" },
      { from: "bukhari-1934", edge: "QUALIFIES", to: "bukhari-1933", status: "verified" },
      { from: "bukhari-1933", edge: "CORROBORATES", to: "muslim-1155", status: "derived" },
    ],
    sufficiency: "sufficient",
    disclaimer: "context-not-fatwa",
    // Genuinely zero: no model was called. Reporting a plausible figure here
    // would make a fixture run spend a real user's daily allowance.
    usage: { inputTokens: 0, outputTokens: 0 },
    // Empty on purpose: no step ran, and a made-up trail is exactly the
    // canned "thinking" adr-020 rules out.
    trail: [],
  };
}

export function createFixtureAgent(): Agent {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "The fixture agent cannot run in production. It returns a canned answer, " +
        "which must never reach a user asking a religious question.",
    );
  }

  return {
    async answer(request, conversationId) {
      return build(request, conversationId);
    },

    async *answerStream(request, conversationId) {
      const response = build(request, conversationId);

      yield { type: "status", stage: "Searching verified narrations" };
      await Bun.sleep(400);

      // Citations before prose, matching the real contract: the interface
      // renders evidence first so a reader sees what an answer rests on
      // before they read the answer.
      yield { type: "citations", citations: response.citations };
      await Bun.sleep(250);
      yield { type: "status", stage: "Composing" };

      // Streamed by word so the cadence resembles real generation. Chunking
      // by character looks like a typewriter effect; by paragraph it looks
      // like nothing streamed at all.
      for (const word of response.answer.split(/(\s+)/)) {
        yield { type: "delta", text: word };
        await Bun.sleep(12);
      }

      yield { type: "done", response };
    },
  };
}
