# ECS task definitions

Five families. They do **not** all travel the same route, and mixing them up breaks a deploy.

| File | Registered by | Image |
|---|---|---|
| `ilmi-server.json` | CI, every push to `main` | ours, rewritten to the commit SHA |
| `ilmi-ingest.json` | CI, every push to `main` | ours, rewritten to the commit SHA |
| `ilmi-migrate.json` | CI, every push to `main` | ours, rewritten to the commit SHA |
| `ilmi-neo4j.json` | **by hand** | upstream `neo4j:5.26-community`, pinned |
| `ilmi-redis.json` | **by hand** | upstream `redis:7.4-alpine`, pinned |

`.github/workflows/deploy.yml` loops over the first three only, rewriting
`containerDefinitions[0].image` to the SHA-tagged build. The last two run upstream images that
have nothing to do with our build, so putting them in that loop would stamp our application
image over a datastore.

Register either of the hand-managed two with:

```bash
aws ecs register-task-definition --cli-input-json file://infra/ecs/ilmi-redis.json
```

⚠️ **`ilmi-neo4j.json` was reconstructed from the live revision on 2026-11-15.** It had been
registered out of band and existed nowhere in the repository, so the only record of how Neo4j was
configured was the live API. If you change Neo4j, change it here and re-register — do not edit the
live revision directly, or the file goes stale again and the next reader has no way to know.

## Why Neo4j and Redis use fixed host ports

Both are addressed by hostname **and a fixed port** (`bolt://neo4j.ilmi.internal:7687`,
`redis.ilmi.internal:6379`), which needs a Cloud Map **A** record. ECS service discovery cannot
maintain one in bridge mode — it only supports SRV, because it assumes a dynamic host port. So the
port is pinned and `infra/aws/sync-discovery.sh` registers the A record by hand.

`ilmi-server` is the opposite: `hostPort: 0`, a dynamic port, because the ALB target group resolves
each target's port individually. **This is load-bearing.** The ECS node's security group
(`sg-07bfa9b7dc305e18a`) admits only TCP **32768-65535** from the ALB's security group, so a fixed
host port on `ilmi-server` would be unreachable — a permanently unhealthy target that looks like an
application fault.

## Single-node caveat

Both host-path volumes (`/var/lib/ilmi/neo4j`, `/var/lib/ilmi/redis`) pin their data to **one** EC2
instance. There is one node today (`i-0117cd502d3804700`; the second was terminated 2026-12-12,
the ASG is capped at 1). `ilmi-qdrant`'s placement constraint pins it to that instance, and its
data has no backup yet (see known-issues). If the cluster ever runs two:

- data does not follow a task that is placed on the other node — it starts empty
- the node security group does **not** admit 7687 or 6379 from itself, so a server task on node B
  cannot reach a datastore on node A. `sync-discovery.sh` would still update DNS to node A's
  address, so it resolves and then refuses to connect — which reads as the datastore being down.

Fix before adding a node: a self-referencing ingress rule on `sg-07bfa9b7dc305e18a` for those two
ports, and a real volume story.
