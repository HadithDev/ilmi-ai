/**
 * Agent construction.
 *
 * The loop itself lands in Phase 4 (see the build order in the plan). This
 * file exists now so the wiring around it is real: the server route, the
 * container and the streaming contract are all complete and exercised, and
 * turning the agent on changes only this file.
 */

import type { AskRequest, AskResponse, AskStreamEvent } from "@ilmi/contracts";
import type { LlmClient } from "../llm/index.ts";
import type { Retriever } from "../retrieval/index.ts";
import { IlmiError } from "../errors.ts";
import type { Agent } from "./types.ts";

export interface AgentDeps {
  llm: LlmClient;
  retriever: Retriever;
}

/** Raised while a capability is wired but not yet built. */
export class NotImplementedError extends IlmiError {
  readonly code = "not_implemented";
}

const PENDING =
  "The answering agent is not built yet. Retrieval (Phase 1–3) must be measurable " +
  "against the gold set before generation is wired up.";

export function createAgent(_deps: AgentDeps): Agent {
  return {
    async answer(_request: AskRequest, _conversationId: string): Promise<AskResponse> {
      throw new NotImplementedError(PENDING);
    },

    // eslint-disable-next-line require-yield -- placeholder; throws before yielding
    async *answerStream(
      _request: AskRequest,
      _conversationId: string,
    ): AsyncIterable<AskStreamEvent> {
      throw new NotImplementedError(PENDING);
    },
  };
}
