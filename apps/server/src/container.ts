/**
 * Composition root.
 *
 * Every long-lived dependency is constructed here, once, at boot — and passed
 * down explicitly. Not a DI framework: just one place where the object graph
 * is assembled, so reading this file tells you what the server depends on.
 *
 * The payoff is testability. A test builds a container with fakes and gets a
 * fully working app without a network, a graph, or an API key.
 */

import {
  createAgent,
  createDb,
  createFixtureAgent,
  createGraphClient,
  createModelClient,
  createRetriever,
  type Agent,
  type Database,
  type GraphClient,
  type LlmClient,
} from "@ilmi/core";
import type { Env } from "./config/env.ts";

export interface Container {
  env: Env;
  db: Database;
  graph: GraphClient;
  llm: LlmClient;
  agent: Agent;
  /** Release pooled resources so in-flight work drains on shutdown. */
  shutdown(): Promise<void>;
}

export function createContainer(env: Env): Container {
  const { db, close: closeDb } = createDb({ url: env.DATABASE_URL });

  const graph = createGraphClient({
    uri: env.NEO4J_URI,
    user: env.NEO4J_USER,
    password: env.NEO4J_PASSWORD,
  });

  // Through the provider port, not a hard-wired vendor client. The port was
  // written and tested before this line was changed, which meant
  // OPENROUTER_API_KEY sat in the secret read by nothing — the kind of gap a
  // passing unit test does not catch, because the adapter worked fine in
  // isolation and simply had no caller.
  const llm = createModelClient({
    provider: env.LLM_PROVIDER,
    openrouterApiKey: env.OPENROUTER_API_KEY,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    appName: "Ilmi AI",
  });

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

  // Retrieval and generation are not built yet, so the real agent throws. In
  // development the fixture agent stands in, which is what makes the interface
  // reviewable before the hardest part of the system exists. It refuses to
  // construct in production, and `loadEnv` refuses the flag there too.
  const agent = env.ILMI_FIXTURE_AGENT ? createFixtureAgent() : createAgent({ llm, retriever });

  return {
    env,
    db,
    graph,
    llm,
    agent,
    async shutdown() {
      await Promise.allSettled([graph.close(), closeDb()]);
    },
  };
}
