/**
 * The question-bank harvest (adr-023), run as a one-off ECS task on the
 * deployed ilmi-server image. Triggered by `.github/workflows/harvest-questions.yml`;
 * everything it prints lands in that workflow's log.
 *
 *   HARVEST_LIMIT      questions per source per run (default 20000)
 *   HARVEST_THRESHOLD  cosine similarity to join a cluster (default 0.85; see domain/question-bank)
 *   HARVEST_DATASETS   comma-separated Hugging Face datasets (default minhalvp/islamqa)
 *   HARVEST_TOP        how many clusters to print (default 200)
 *   STACKEXCHANGE_KEY  optional; raises the Stack Exchange quota from 300 to 10,000 a day
 *
 * Reads only its own env, not `loadEnv`, because it needs two of the server's
 * variables and should not fail on the other twenty.
 *
 * Writes only the question-bank tables. Spends embedding credit: about 20
 * tokens a question with bge-m3 at $0.01 per million — under a cent a run.
 */

import { z } from "zod";
import {
  createDb,
  createOpenRouterEmbeddings,
  harvestQuestions,
  HuggingFaceSource,
  StackExchangeSource,
  topAskedQuestions,
} from "@ilmi/core";

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  OPENROUTER_API_KEY: z.string().min(1),
  EMBEDDING_MODEL: z.string().min(1).default("baai/bge-m3"),
  HARVEST_LIMIT: z.coerce.number().int().positive().default(20_000),
  HARVEST_THRESHOLD: z.coerce.number().min(0.5).max(0.99).default(0.85),
  HARVEST_DATASETS: z.string().default("minhalvp/islamqa"),
  HARVEST_TOP: z.coerce.number().int().positive().max(2000).default(200),
  STACKEXCHANGE_KEY: z.string().default(""),
});

const env = Env.parse(process.env);
const { db, close } = createDb({ url: env.DATABASE_URL, maxConnections: 2 });

try {
  const sources = [
    new StackExchangeSource(env.STACKEXCHANGE_KEY),
    ...env.HARVEST_DATASETS.split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => new HuggingFaceSource(d)),
  ];
  const report = await harvestQuestions(
    db,
    sources,
    createOpenRouterEmbeddings({ apiKey: env.OPENROUTER_API_KEY, model: env.EMBEDDING_MODEL }),
    { sourceLimit: env.HARVEST_LIMIT, threshold: env.HARVEST_THRESHOLD, log: (l) => console.log(l) },
  );

  console.log(`\nharvest ${report.harvestId}: ${report.questions} questions in ${report.clusters} clusters`);
  console.log("\nClosest joins to the threshold (for tuning it):");
  for (const b of report.borderline) console.log(`  ${b.similarity}  "${b.member}"  ->  "${b.leader}"`);

  console.log(`\nTop ${env.HARVEST_TOP}:`);
  for (const c of await topAskedQuestions(db, env.HARVEST_TOP)) {
    console.log(
      `${c.rank}. ${c.canonical}  [asked ${c.size}x on ${c.sources} source(s), ${c.languages.join("/")}` +
        `${c.topics.length ? `, ${c.topics.join(", ")}` : ""}, score ${c.popularity.toFixed(2)}]`,
    );
    for (const e of c.examples.slice(1)) console.log(`     ~ ${e.question} (${e.source})`);
  }
} finally {
  await close();
}
