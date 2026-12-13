/**
 * API client.
 *
 * Types come from `@ilmi/contracts`, which the server validates against — so
 * a change to a response shape is a compile error here rather than a runtime
 * surprise. That shared definition is the main reason both sides are
 * TypeScript.
 */

import type { AgentStep, AskRequest, AskStreamEvent, Citation, LibraryResponse } from "@ilmi/contracts";

/** Relative in development (Vite proxies /v1) and in production (same origin
 *  behind the load balancer), so no environment branching is needed. */
const BASE = "/v1";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    // Sessions live in an httpOnly cookie, so every call must send credentials.
    credentials: "include",
    headers: { "content-type": "application/json", ...init.headers },
    ...init,
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: { code?: string; message?: string } }
      | null;
    throw new ApiError(
      response.status,
      body?.error?.code ?? "unknown",
      body?.error?.message ?? response.statusText,
    );
  }

  return (await response.json()) as T;
}

/* ── Auth ─────────────────────────────────────────────────────────────────── */

export interface User {
  id: string;
  email: string;
  displayName: string | null;
  language: string;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ user: User }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),

  me: () => request<{ user: User }>("/auth/me"),

  conversations: () =>
    request<{ conversations: ConversationSummary[] }>("/conversations"),

  conversation: (id: string) =>
    request<{ conversation: ConversationSummary; messages: StoredMessage[] }>(
      `/conversations/${id}`,
    ),

  deleteConversation: (id: string) =>
    request<{ ok: true }>(`/conversations/${id}`, { method: "DELETE" }),
};

export interface ConversationSummary {
  id: string;
  language: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[] | null;
  traversal: Array<{ from: string; edge: string; to: string; status: string }> | null;
  sufficiency: string | null;
  /** Null for answers from before the trail was stored. */
  trail: AgentStep[] | null;
  createdAt: string;
}

/* ── Streaming ────────────────────────────────────────────────────────────── */

/**
 * Ask a question and yield events as they arrive.
 *
 * `fetch` with manual SSE parsing rather than `EventSource`, because
 * EventSource cannot issue a POST and the question does not belong in a query
 * string — it is user content, and putting it in a URL puts it in access logs.
 */
export async function* askStream(
  body: AskRequest,
  signal?: AbortSignal,
): AsyncGenerator<AskStreamEvent> {
  const response = await fetch(`${BASE}/ask/stream`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    // Spread rather than assigned: with exactOptionalPropertyTypes an explicit
    // `undefined` is not the same as an absent key, and fetch's signal is
    // typed `AbortSignal | null`.
    ...(signal ? { signal } : {}),
  });

  if (!response.ok || !response.body) {
    const err = (await response.json().catch(() => null)) as
      | { error?: { code?: string; message?: string } }
      | null;
    throw new ApiError(
      response.status,
      err?.error?.code ?? "stream_failed",
      err?.error?.message ?? "Could not start the answer",
    );
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;

      // SSE frames are separated by a blank line. A chunk can split a frame
      // anywhere, so only whole frames are consumed and the remainder is kept.
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
        if (!dataLine) continue;
        try {
          yield JSON.parse(dataLine.slice(5).trim()) as AskStreamEvent;
        } catch {
          // A malformed frame is not worth killing the stream over — the
          // terminal `done` event carries the authoritative response anyway.
        }
      }
    }
  } finally {
    // Releases the connection when the caller stops early, e.g. the user
    // navigates away mid-answer.
    await reader.cancel().catch(() => {});
  }
}

/**
 * What the library holds.
 *
 * Unauthenticated on the server, so this works before sign-in — the sources
 * page is readable by anyone deciding whether to trust the thing.
 */
export function getLibrary(): Promise<LibraryResponse> {
  return request<LibraryResponse>("/library");
}
