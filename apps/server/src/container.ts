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
  createEvidenceExpander,
  librarySummary,
  recentTurns,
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

export interface ContainerOptions {
  /** Wraps the model client, e.g. to meter usage per job in the model
   *  comparison (`ops/compare-models.ts`). */
  wrapLlm?: (llm: LlmClient) => LlmClient;
}

export function createContainer(env: Env, options: ContainerOptions = {}): Container {
  const { db, close: closeDb } = createDb({ url: env.DATABASE_URL });


  // Through the provider port, not a hard-wired vendor client. The port was
  // written and tested before this line was changed, which meant
  // OPENROUTER_API_KEY sat in the secret read by nothing — the kind of gap a
  // passing unit test does not catch, because the adapter worked fine in
  // isolation and simply had no caller.
  const baseLlm = createModelClient({
    provider: env.LLM_PROVIDER,
    openrouterApiKey: env.OPENROUTER_API_KEY,
    ...(env.ANTHROPIC_API_KEY ? { anthropicApiKey: env.ANTHROPIC_API_KEY } : {}),
    appName: "Ilmi AI",
    models: modelOverrides(env),
  });
  const llm = options.wrapLlm ? options.wrapLlm(baseLlm) : baseLlm;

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

  // Detailed answers look again after their first round: a gap-driven search
  // and one hop along what the corpus itself connects. Concise answers stop
  // after the router's phrasings. RETRIEVAL_ROUNDS used to switch this on for
  // every answer; it now sets how many extra rounds a detailed answer gets,
  // and 0 means the default of one.
  const expander = createEvidenceExpander({
    base: baseRetriever,
    db,
    llm,
    maxRounds: env.RETRIEVAL_ROUNDS > 0 ? env.RETRIEVAL_ROUNDS : 1,
    traversalLimit: env.TRAVERSAL_LIMIT,
  });

  // The real agent now. The fixture remains selectable because it is useful
  // for interface work with no model spend and no corpus — but it is no longer
  // the only thing that answers, and it is refused in production.
  const agent = env.ILMI_FIXTURE_AGENT
    ? createFixtureAgent()
    : createAgent({
        llm,
        retriever: baseRetriever,
        expander,
        history: (conversationId) => recentTurns(db, conversationId),
        library: describeLibrary(db),
      });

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

/**
 * One sentence on what Ilmi holds, for "what can you help me with?".
 *
 * Cached for ten minutes: it is a grouped count over the corpus, and small
 * talk should not pay for it on every message. Counts change a book at a time,
 * so ten minutes stale is still true in every way a reader would notice.
 */
function describeLibrary(db: Database): () => Promise<string> {
  let cached: { text: string; at: number } | null = null;
  return async () => {
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.text;
    const books = await librarySummary(db);
    const total = books.reduce((n, b) => n + b.hadithCount, 0);
    const text = books.length
      ? `${books.length} verified hadith collections (${books.map((b) => b.name).join(", ")}), ` +
        `${total.toLocaleString("en")} hadith in Arabic, English and Urdu. ` +
        "Qur'an and tafsir are held but not searched yet, so answers cite hadith."
      : "No hadith yet.";
    cached = { text, at: Date.now() };
    return text;
  };
}

/** The `MODEL_<JOB>` overrides that are set, keyed by job. */
export function modelOverrides(env: Pick<Env, "MODEL_ROUTE" | "MODEL_QUICK" | "MODEL_REFLECTION" | "MODEL_GENERATION">) {
  const out: Partial<Record<"route" | "quick" | "reflection" | "generation", string>> = {};
  if (env.MODEL_ROUTE) out.route = env.MODEL_ROUTE;
  if (env.MODEL_QUICK) out.quick = env.MODEL_QUICK;
  if (env.MODEL_REFLECTION) out.reflection = env.MODEL_REFLECTION;
  if (env.MODEL_GENERATION) out.generation = env.MODEL_GENERATION;
  return out;
}
