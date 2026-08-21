/**
 * Composition root.
 *
 * Every long-lived dependency is constructed here, once, at boot — and passed
 * down explicitly. Not a DI framework: just one place where the object graph
 * is assembled, so that reading this file tells you what the server actually
 * depends on.
 *
 * The payoff is testability. A test builds a container with fakes and gets a
 * fully working app without a network, a graph, or an API key.
 */

import {
  createAgent,
  createGraphClient,
  createLlmClient,
  createRetriever,
  type Agent,
  type GraphClient,
  type LlmClient,
} from "@ilmi/core";
import type { Env } from "./config/env.ts";

export interface Container {
  env: Env;
  graph: GraphClient;
  llm: LlmClient;
  agent: Agent;
  /** Release pooled resources so in-flight work drains on shutdown. */
  shutdown(): Promise<void>;
}

export function createContainer(env: Env): Container {
  const graph = createGraphClient({
    uri: env.NEO4J_URI,
    user: env.NEO4J_USER,
    password: env.NEO4J_PASSWORD,
  });

  const llm = createLlmClient(env.ANTHROPIC_API_KEY);

  const retriever = createRetriever({
    graph,
    // The embedding model is deliberately unchosen. It is the one decision
    // that should be settled by measuring recall per language against the
    // gold set rather than by argument — multilingual quality varies sharply
    // across Arabic and Urdu, and vendor benchmarks do not predict it.
    embed: async () => {
      throw new Error("No embedding model configured — chosen in Phase 1 by measurement");
    },
  });

  const agent = createAgent({ llm, retriever });

  return {
    env,
    graph,
    llm,
    agent,
    async shutdown() {
      await graph.close();
    },
  };
}
