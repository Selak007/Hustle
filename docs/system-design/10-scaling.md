# 10 — Scaling & Advanced System Design

The honest framing first: **Hustle does not need to scale.** One Render instance
and one Neon database will serve thousands of users comfortably. This chapter is
about the *reasoning* — what breaks, in what order, and what you'd do — because
that reasoning is what system-design interviews and real growth both require.

## 10.1 Estimate before you design (back-of-envelope)

Assume 100,000 daily active users, each opening the app 3×/day.

```
Writes:  ~8 task mutations/user/day × 100k        = 800k writes/day ≈ 10 wps
Reads:   3 sessions × (1 me + 2 tasks + 1 rollover + 1 summary + 1 heatmap)
         ≈ 18 requests/user/day × 100k            = 1.8M req/day ≈ 21 rps avg
Peak:    diurnal spike ~5×, plus a morning burst  ≈ 100–150 rps
Storage: 8 tasks/day × 365 × 100k × ~120 bytes    ≈ 35 GB/year (tasks)
         daily_logs: 365 × 100k × ~50 B           ≈ 1.8 GB/year
Egress:  heatmap ≈ 365 rows × ~90 B ≈ 33 kB, fetched ~6×/user/day
                                                  ≈ 20 GB/day  ← the real cost!
```

Two conclusions fall straight out of the arithmetic, before any architecture:

1. **The workload is tiny.** 150 rps of simple indexed queries is one modest
   Postgres instance. Most "scaling" instincts here would be premature.
2. **The heatmap payload dominates bandwidth**, and it's refetched after every
   single task toggle. Fixing *that one thing* (§10.4) beats every other
   optimisation combined.

Numbers worth memorising: L1 cache ~1 ns, RAM ~100 ns, SSD random read ~100 µs,
same-datacentre RTT ~0.5 ms, cross-continent RTT ~150 ms. *Anything that avoids
a network round trip is worth 1000 CPU operations.*

## 10.2 Vertical vs horizontal

- **Vertical (scale up)** — bigger box. Zero code change, instant, has a ceiling,
  and is still a single point of failure. **Always do this first.** It is
  astonishing how far a big Postgres and a couple of app instances go.
- **Horizontal (scale out)** — more boxes. Unbounded, but demands statelessness,
  a load balancer, distributed caching/locking, and it introduces partial
  failure — the source of essentially every distributed-systems hard problem.

Hustle is already **horizontally scalable at the app tier**: JWTs mean no server
session, nothing is stored on local disk, the pool reconnects. Two things break
the moment you run instance #2:

1. `schema.sql` at boot → concurrent DDL → crash loop (chapter 03 §3.8).
2. In-memory rate-limit counters (once you add them) → each instance counts
   separately → move the store to Redis.

## 10.3 The scaling ladder for this app

```
Stage 0  today          1 Node instance · Neon · no cache
Stage 1  10k users      + indexes fixed, N+1 removed, response caching, CDN for static
Stage 2  100k users     + 2–4 app instances behind the LB, Redis cache, PgBouncer
Stage 3  1M users       + read replicas for heatmap/summary, background job queue,
                          per-user aggregate cached in Redis
Stage 4  10M users      + partition tasks by month, shard by user_id, archive
                          cold years to object storage, regional deployments
```

Each stage is triggered by a *measurement*, never by a hunch. Do not build
stage 3 while you're at stage 0 — that's how projects die.

## 10.4 Fix the obvious things first (in strict order)

1. **Three round trips per checkbox → one.** Have
   `PATCH /api/tasks/:id/complete` return `{ task, dayLog, totalScore, streak }`.
   Kills two full HTTP round trips *and* two DB round trips per click, at zero
   infrastructure cost. This is the single best change in the whole application.
2. **Sargable heatmap predicate** — `log_date >= make_date(y,1,1) AND < make_date(y+1,1,1)`
   instead of `EXTRACT(YEAR ...)` (chapter 04 §4.4).
3. **Set-based rollover** — one `WITH ... UPDATE ... INSERT ... SELECT` instead of
   2N queries in a loop (chapter 03 §3.5).
4. **Streak in SQL** — the gap-and-islands window query instead of loading all
   history into Node (chapter 05 §5.3).
5. **Denormalise the total** — `users.total_score` maintained incrementally, so
   `/summary` stops doing `SUM()` over the user's entire history on every load.
6. **HTTP caching + ETags + a CDN for static assets** (chapter 08 §8.7).

Notice that items 1–5 are *code*, not infrastructure. **Most "scaling problems"
are actually query and round-trip problems.**

## 10.5 Caching layers

```
Browser cache → CDN edge → Redis (shared) → in-process LRU → Postgres shared_buffers
```

What's worth caching in Hustle, and how:

| Data | Key | TTL | Invalidate on |
|---|---|---|---|
| Heatmap for a **past** year | `hm:{uid}:{year}` | 24 h | never (immutable) |
| Heatmap for the current year | `hm:{uid}:{year}` | 60 s | any task write |
| Summary (score/streak) | `sum:{uid}` | 60 s | any task write |
| User row for `/me` | `u:{uid}` | 5 min | profile update |

Patterns to know by name:

- **Cache-aside (lazy loading)** — read cache, miss → read DB → populate. The
  default; simple; first request after invalidation is slow.
- **Write-through** — write DB and cache together. Always fresh, slower writes.
- **Write-behind** — write cache, flush to DB async. Fast, risks data loss.
- **Refresh-ahead** — proactively refresh hot keys before expiry.

Failure modes to know by name:

- **Thundering herd / cache stampede** — a hot key expires and 10k requests all
  miss simultaneously. Fix: a per-key lock, or randomised jitter on TTLs.
- **Cache penetration** — repeated lookups of a key that doesn't exist. Fix:
  cache the negative result, or a Bloom filter.
- **Stale reads** — the fundamental price. Decide explicitly how stale is OK. For
  a personal tracker, 60 s is invisible; for a bank balance, unacceptable.

Eviction policies: **LRU** (default choice), LFU (better for skewed popularity),
TTL-only, FIFO. Redis's `allkeys-lru` is what you want.

## 10.6 Database scaling

**Read replicas.** Heatmap and summary are read-only and tolerate a second of
staleness → route them to a replica; keep writes on the primary. The catch is
**replication lag**: complete a task, immediately refetch the heatmap from a
replica, and you may see the old score. Solutions: read-your-own-writes routing
(send a user to the primary for N seconds after their write), or return the new
state in the write response (§10.4 item 1 — which fixes both problems at once).

**Partitioning** (one DB, many physical tables):

```sql
CREATE TABLE tasks (...) PARTITION BY RANGE (target_date);
CREATE TABLE tasks_2026_08 PARTITION OF tasks
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
```

Old months become drop-a-partition-fast to archive, and queries for a date range
touch one partition (**partition pruning**).

**Sharding** (many DBs). Hustle's shard key is obvious and clean: **`user_id`**.
Every query already filters by it and no query joins across users, so there are
no cross-shard queries, no distributed transactions, no scatter-gather. Most apps
would kill for that property — recognise it and say so out loud in an interview.

```
shard = hash(user_id) % N            ← simple, but resharding moves everything
shard = consistent_hash(user_id)     ← ring: adding a shard moves only 1/N of keys
shard = lookup_table[user_id]        ← flexible, needs a directory service
```

Costs of sharding: no cross-shard joins/aggregates, globally unique ids need
UUID/snowflake, hot shards ("celebrity user"), operational complexity ×N.
**Shard last**, after replicas, caching, partitioning, and vertical scaling.

**CAP theorem** in one line: during a network **P**artition you must choose
**C**onsistency or **A**vailability. Single-primary Postgres is CP — during a
partition, writes fail rather than diverge. For a task tracker that's the right
choice; for a shopping cart, AP + conflict resolution is often better.

## 10.7 Background jobs and queues

Rollover is the natural first job (chapter 05 §5.2): it should run server-side at
each user's local midnight, not be triggered by whoever opens a browser tab.

```
Stage 1  node-cron in-process         — breaks with >1 instance (both fire)
Stage 2  cron + pg_advisory_lock      — only one instance wins the lock ✅ good for a long time
Stage 3  pg-boss (queue inside Postgres) — retries, scheduling, no new infra
Stage 4  BullMQ + Redis, or SQS       — separate worker processes, autoscaling
```

What a real queue buys you: **retries with exponential backoff**, dead-letter
queues, concurrency control, visibility, and decoupling (the API stays fast
because slow work is deferred).

Two properties every job must have:

- **Idempotency** — jobs *will* run twice (at-least-once delivery is the norm).
  Design the work so a duplicate is a no-op: `WHERE completed = false AND
  target_date < today` mostly does this, but you also need a unique constraint or
  per-user lock to stop two *concurrent* runs (chapter 03 §3.7).
- **Poison-message handling** — one user whose data crashes the worker must not
  block every other user. Catch per-user, log, continue, dead-letter.

Delivery semantics worth knowing: at-most-once (may lose), at-least-once (may
duplicate — the practical default), exactly-once (a marketing term; achieved in
practice as at-least-once + idempotent consumers).

## 10.8 Event sourcing and CQRS (you're already halfway there)

`daily_logs` is a **read model**: a precomputed projection maintained on write,
serving queries that would otherwise aggregate `tasks`. That is
**CQRS** (Command Query Responsibility Segregation) in embryo.

The full pattern:

```
Commands → append immutable EVENTS  (TaskCreated, TaskCompleted, TaskRolled)
                    │
                    ├─► projection: daily_logs   (heatmap)
                    ├─► projection: user_totals  (score/streak)
                    └─► projection: tag_stats    (future analytics)
```

Benefits: complete audit trail, time travel ("what did my board look like on
March 3?"), new projections rebuildable from history, natural undo.
Costs: more moving parts, eventual consistency between projections, and event
schema versioning forever.

Verdict for Hustle: **don't event-source the whole app.** But an append-only
`task_events` table alongside the current design gives you 80% of the benefit
(audit, analytics, undo, "you've rolled this 5 times") for ~50 lines. That's
add-on #14.

## 10.9 Reliability patterns

- **Timeouts everywhere.** Currently `connectionTimeoutMillis: 0` means "wait
  forever". Every network call must have a deadline, or one slow dependency
  cascades into total unavailability.
- **Retries with exponential backoff + jitter.** `1s, 2s, 4s, 8s` ± random.
  Without jitter, all clients retry in lockstep and you DDoS yourself
  (the **thundering herd**). Only retry **idempotent** operations.
- **Circuit breaker.** After N consecutive failures, stop calling the dependency
  for T seconds (open), then let one probe through (half-open). Prevents piling
  requests onto something already dying.
- **Bulkheads.** Separate pools per workload so a slow analytics query can't
  exhaust the connections your login endpoint needs.
- **Graceful degradation.** If the heatmap query fails, still render the task
  list. `heatmap.js` already does this (`catch → renderHeatmap([])`) — a small,
  genuinely good instinct.
- **Load shedding.** Under overload, reject cheaply (429/503) rather than queue
  everything and time out.

## 10.10 If you rebuilt Hustle for 10M users

```
                       ┌── CDN (static assets, cached heatmap SVG) ──┐
   Users ── DNS/GeoDNS ─┤                                             ├─► object storage
                       └── API Gateway (TLS, WAF, rate limit, authn) ─┘
                                    │
                    ┌───────────────┼────────────────┐
                    ▼               ▼                ▼
              task-service    stats-service     auth-service
                    │               │                │
              Postgres         Redis + read      Postgres (users)
              (sharded by      replicas          + refresh tokens
               user_id,             ▲
               partitioned          │
               by month)      projections built from
                                    │
                    └──► Kafka (task events) ──► worker fleet
                                                 (rollover, streaks,
                                                  notifications, analytics)
```

And the essential caveat: **this design is worse than the current one for the
actual problem.** Distributed systems trade simplicity for scale. Only pay when
the measurement says you must. Knowing when *not* to build this diagram is the
senior skill; knowing how to draw it is the interview skill.

---
**Prev:** [09 — Deployment](09-deployment-ops.md) · **Next:** [11 — Testing & CI/CD](11-testing-cicd.md)
