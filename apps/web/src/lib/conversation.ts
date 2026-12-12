/**
 * Conversation state.
 *
 * One hook owning the turn list, the in-flight stream and its lifecycle. Kept
 * out of the components so the view can stay declarative — and so cancelling
 * an answer has exactly one place to happen.
 */

import { useCallback, useRef, useState } from "react";
import type { AnswerDepth, AnswerMode, AnswerRoute, Citation, Language } from "@ilmi/contracts";
import { api, askStream, ApiError, type StoredMessage } from "./api";

export interface Turn {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
  traversal: Array<{ from: string; edge: string; to: string; status: string }>;
  sufficiency: string | null;
  /** Which path the answer took. Unknown for turns restored from history,
   *  which predate storing it. */
  route?: AnswerRoute;
  /** True while tokens are still arriving, so the view can show a cursor. */
  streaming: boolean;
  error?: string;
}

export function useConversation() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const patchLast = useCallback((patch: Partial<Turn>) => {
    setTurns((current) =>
      current.map((turn, index) => (index === current.length - 1 ? { ...turn, ...patch } : turn)),
    );
  }, []);

  const send = useCallback(
    async (question: string, language: Language, mode: AnswerMode, depth: AnswerDepth = "concise") => {
      // One answer at a time. A second question mid-stream would interleave
      // deltas from two answers into the same turn.
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;

      setBusy(true);
      setStatus(null);
      setTurns((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          question,
          answer: "",
          citations: [],
          traversal: [],
          sufficiency: null,
          streaming: true,
        },
      ]);

      try {
        for await (const event of askStream(
          { question, language, mode, depth, ...(conversationId ? { conversationId } : {}) },
          controller.signal,
        )) {
          switch (event.type) {
            case "status":
              setStatus(event.stage);
              break;
            case "citations":
              // Arrive before the prose, so evidence renders while the answer
              // is still being written.
              patchLast({ citations: event.citations });
              break;
            case "delta":
              setTurns((current) =>
                current.map((turn, index) =>
                  index === current.length - 1
                    ? { ...turn, answer: turn.answer + event.text }
                    : turn,
                ),
              );
              break;
            case "done":
              patchLast({
                answer: event.response.answer,
                citations: event.response.citations,
                traversal: event.response.traversal,
                sufficiency: event.response.sufficiency,
                route: event.response.route,
                streaming: false,
              });
              setConversationId(event.response.conversationId);
              break;
            case "error":
              patchLast({ streaming: false, error: event.message });
              break;
          }
        }
      } catch (caught) {
        if (controller.signal.aborted) return;
        patchLast({
          streaming: false,
          error:
            caught instanceof ApiError
              ? caught.message
              : "Lost connection while answering. Try again.",
        });
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
          setStatus(null);
        }
      }
    },
    [conversationId, patchLast],
  );

  const stop = useCallback(() => {
    abort.current?.abort();
    patchLast({ streaming: false });
    setBusy(false);
    setStatus(null);
  }, [patchLast]);

  const reset = useCallback(() => {
    abort.current?.abort();
    setTurns([]);
    setConversationId(null);
    setBusy(false);
    setStatus(null);
  }, []);

  /** Load a past conversation, pairing each question with its answer. */
  const load = useCallback(async (id: string) => {
    abort.current?.abort();
    setBusy(true);
    try {
      const { messages } = await api.conversation(id);
      const restored: Turn[] = [];
      for (const message of messages as StoredMessage[]) {
        if (message.role === "user") {
          restored.push({
            id: message.id,
            question: message.content,
            answer: "",
            citations: [],
            traversal: [],
            sufficiency: null,
            streaming: false,
          });
        } else {
          const last = restored[restored.length - 1];
          if (last) {
            last.answer = message.content;
            last.citations = message.citations ?? [];
            last.traversal = message.traversal ?? [];
            last.sufficiency = message.sufficiency;
          }
        }
      }
      setTurns(restored);
      setConversationId(id);
    } finally {
      setBusy(false);
    }
  }, []);

  return { turns, conversationId, status, busy, send, stop, reset, load };
}
