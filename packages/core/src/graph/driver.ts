/**
 * Neo4j connection management.
 *
 * The driver is a long-lived, pooled object — created once at boot and shared.
 * Sessions are cheap and short-lived and must always be closed, which is what
 * `read`/`write` below exist to guarantee.
 */

import neo4j, { type Driver, type QueryResult, type RecordShape } from "neo4j-driver";
import { UpstreamError } from "../errors.ts";

export interface GraphConfig {
  uri: string;
  user: string;
  password: string;
  /** Neo4j Community supports a single database; named here for clarity. */
  database?: string;
}

export interface GraphClient {
  /** Run a read query. Routed to a follower in a cluster, if there is one. */
  read<T extends RecordShape>(cypher: string, params?: Record<string, unknown>): Promise<T[]>;
  /** Run a write query. */
  write<T extends RecordShape>(cypher: string, params?: Record<string, unknown>): Promise<T[]>;
  /** Verify connectivity. Used by the health check and the infra smoke test. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createGraphClient(config: GraphConfig): GraphClient {
  const driver: Driver = neo4j.driver(
    config.uri,
    neo4j.auth.basic(config.user, config.password),
    {
      // Fail fast rather than queueing behind an unavailable database: a slow
      // graph should surface as an error the agent can report, not as a
      // request that hangs until the client times out.
      connectionAcquisitionTimeout: 10_000,
      maxConnectionPoolSize: 50,
    },
  );

  const database = config.database;

  async function run<T extends RecordShape>(
    mode: "READ" | "WRITE",
    cypher: string,
    params: Record<string, unknown>,
  ): Promise<T[]> {
    const session = driver.session({
      defaultAccessMode: mode === "READ" ? neo4j.session.READ : neo4j.session.WRITE,
      ...(database ? { database } : {}),
    });
    try {
      const result: QueryResult<T> = await session.run<T>(cypher, params);
      return result.records.map((record) => record.toObject());
    } catch (cause) {
      // Include the driver's own message. A bare "Graph write failed" hides
      // exactly the detail needed — a missing parameter, a constraint
      // violation — and turns a one-line fix into a hunt.
      const detail = cause instanceof Error ? `: ${cause.message}` : "";
      throw new UpstreamError(`Graph ${mode.toLowerCase()} failed${detail}`, "neo4j", { cause });
    } finally {
      // Always close. A leaked session holds a pooled connection until the
      // acquisition timeout starts rejecting every other query.
      await session.close();
    }
  }

  return {
    read: (cypher, params = {}) => run("READ", cypher, params),
    write: (cypher, params = {}) => run("WRITE", cypher, params),
    async ping() {
      try {
        await driver.verifyConnectivity();
      } catch (cause) {
        throw new UpstreamError("Graph unreachable", "neo4j", { cause });
      }
    },
    close: () => driver.close(),
  };
}
