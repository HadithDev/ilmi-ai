/**
 * Server entrypoint.
 *
 * The only file that touches the process: reads configuration, builds the
 * container, starts listening, and shuts down cleanly. Everything it does is
 * sequenced so that a misconfigured deployment fails immediately and visibly
 * rather than accepting traffic it cannot serve.
 */

import { createApp } from "./app.ts";
import { createContainer } from "./container.ts";
import { loadEnv } from "./config/env.ts";

const env = loadEnv();
const container = createContainer(env);
const app = createApp(container);

const server = Bun.serve({
  port: env.PORT,
  fetch: app.fetch,
  // The agent holds a connection open while it retrieves and generates.
  // Bun's default idle timeout would cut a long `context`-mode answer off
  // mid-stream, which reads to a user as the system giving up.
  idleTimeout: 120,
});

console.log(
  JSON.stringify({
    level: "info",
    message: "server listening",
    port: server.port,
    env: env.NODE_ENV,
  }),
);

/**
 * Graceful shutdown.
 *
 * ECS sends SIGTERM and waits before SIGKILL. Draining in that window lets
 * in-flight answers finish instead of being severed — a deploy should not
 * look like an outage to whoever was mid-question.
 */
async function shutdown(signal: string): Promise<void> {
  console.log(JSON.stringify({ level: "info", message: "shutting down", signal }));
  await server.stop(false);
  await container.shutdown();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
