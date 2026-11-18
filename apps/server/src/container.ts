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
  createModelClient,
  createOpenRouterEmbeddings,
  createAgenticRetriever,
  createReranker,
  createRetriever,
  createVectorStore,
  type Agent,
  type Database,
  type LlmClient,
  type VectorStore,
} from "@ilmi/core";
import type { Env } from "./config/env.ts";

export interface Container {
  env: Env;
  db: Database;
  /** Exposed so readiness can assert the store is POPULATED, not just reachable. */
  vectors: VectorStore;
  llm: LlmClient;
  agent: Agent;
  /** Release pooled resources so in-flight work drains on shutdown. */
  shutdown(): Promise<void>;
}

export function createContainer(env: Env): Container {
  const { db, close: closeDb } = createDb({ url: env.DATABASE_URL });


  // Through the provider port, not a hard-wired vendor client. The port was
  // written and tested before this line was changed, which meant
  // OPENROUTER_API_KEY sat in the secret read by nothing — the kind of gap a
  // passing unit test does not catch, because the adapter worked fine in
  // isolation and simply had no caller.
  const llm = createModelClient({
    provider: env.LLM_PROVIDER,
    openrouterApiKey: env.OPENROUTER_API_KEY,
    ...(env.ANTHROPIC_API_KEY ? { anthropicApiKey: env.ANTHROPIC_API_KEY } : {}),
    appName: "Ilmi AI",
  });

  // The SAME model that produced the stored vectors. A different one shares
  // no space with them and cosine distance between the two is meaningless —
  // with nothing failing, so retrieval would simply return wrong rows.
  // Not a non-null assertion any more: `loadEnv` requires this key
  // unconditionally, because the embedder has no other provider.
  const embedder = createOpenRouterEmbeddings({
    apiKey: env.OPENROUTER_API_KEY,
    model: env.EMBEDDING_MODEL,
  });

  // Qdrant answers "what is similar"; Postgres answers "what is this, and may
  // it be cited". The ids are the join between them.
  const vectors = createVectorStore({
    url: env.QDRANT_URL,
    ...(env.QDRANT_API_KEY ? { apiKey: env.QDRANT_API_KEY } : {}),
  });

  // Off unless configured. See RERANK_PROVIDER — this changes which evidence
  // reaches an answer, so it is not on by default.
  const reranker = createReranker({
    provider: env.RERANK_PROVIDER,
    apiKey: env.OPENROUTER_API_KEY,
    ...(env.RERANK_MODEL ? { model: env.RERANK_MODEL } : {}),
    appName: "Ilmi AI",
  });

  const baseRetriever = createRetriever({
    db,
    vectors,
    rerank: reranker,
    embed: async (text, role) => {
      const [vector] = await embedder.embed([text], { role });
      return vector!;
    },
  });

  // One search becomes several, plus expansion along what the corpus itself
  // connects. Off by default: it multiplies model calls per question, and the
  // single-shot behaviour is what every measurement so far was taken against.
  const retriever = env.RETRIEVAL_ROUNDS > 0
    ? createAgenticRetriever({
        base: baseRetriever,
        db,
        llm,
        maxRounds: env.RETRIEVAL_ROUNDS,
        traversalLimit: env.TRAVERSAL_LIMIT,
      })
    : baseRetriever;

  // The real agent now. The fixture remains selectable because it is useful
  // for interface work with no model spend and no corpus — but it is no longer
  // the only thing that answers, and it is refused in production.
  const agent = env.ILMI_FIXTURE_AGENT ? createFixtureAgent() : createAgent({ llm, retriever });

  return {
    env,
    db,
    vectors,
    llm,
    agent,
    async shutdown() {
      await Promise.allSettled([closeDb()]);
    },
  };
}
