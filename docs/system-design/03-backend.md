# 03 — Backend Architecture

Files: `server/server.js`, `server/routes/*`, `server/middleware/auth.js`, `server/controllers/*`

## 3.1 What Node.js actually is

Node = **V8** (JIT-compiles JS to machine code) + **libuv** (an event loop and a
thread pool for things the OS can't do asynchronously) + core libraries.

```
        ┌──────── your JS (single thread) ────────┐
        │  controllers, express, pg client        │
        └───────────────┬─────────────────────────┘
                        │  syscalls / callbacks
        ┌───────────────▼─────────────────────────┐
        │ libuv event loop                        │
        │  timers → pending → poll → check → close│
        │  + 4-thread pool (fs, dns, crypto, zlib)│
        └─────────────────────────────────────────┘
```

Consequences that matter for Hustle:

- **One CPU-heavy line blocks every user.** `bcrypt.hash(password, 10)` costs
  ~100 ms of pure CPU. `bcryptjs` (what's installed) is a **pure-JS**
  implementation, so it runs *on the event loop* and blocks it. The native
  `bcrypt` package offloads to libuv's thread pool instead. On a single free-tier
  instance, 10 simultaneous signups = 1 second of frozen server. Fix: swap to
  `bcrypt` (native) or `argon2`.
- **`fs.readFileSync(schema.sql)` at boot** (server.js:35) is blocking — but it
  runs before `listen()`, so nobody is waiting. Blocking during startup is fine;
  blocking per-request is not.
- **Scaling is horizontal, not threaded.** One Node process uses one core. Use
  `cluster`/PM2 or, better, more container instances behind the load balancer.
  Hustle is already stateless (JWT, no in-memory sessions) so this works today —
  that's the payoff of statelessness.

## 3.2 Express and the middleware chain

Express is a **chain-of-responsibility**: an ordered array of
`(req, res, next)` functions. Each either responds or calls `next()`.

```js
// server.js — order IS behaviour
app.use(cors());                              // 1. CORS headers on everything
app.use(express.json());                      // 2. body stream → req.body
app.use('/api/auth',  authRoutes);            // 3. mounted routers
app.use('/api/tasks', taskRoutes);
app.use('/api/stats', statsRoutes);
app.use(express.static('public'));            // 4. static files
app.get('/{*splat}', sendFile('index.html')); // 5. SPA catch-all
```

Reorder 3 and 4 and a file named `public/api` would shadow your API. Put
`express.json()` after the routers and every `req.body` is `undefined`. This
ordering sensitivity is the #1 source of "why is my Express app doing that".

Routers are **mini-apps** mountable at a path prefix. `routes/tasks.js` does:

```js
router.use(auth);                    // gate ALL task routes
router.get('/', taskController.getTasks);
```

That single `router.use(auth)` is a *good* security pattern: **fail-closed by
default at the router level**, rather than remembering to add `auth` to each
route (which is how endpoints accidentally ship unauthenticated). Contrast
`routes/auth.js`, which correctly applies `auth` only to `/me`.

### The four middleware categories

| Kind | Signature | Example here |
|---|---|---|
| Application-level | `app.use(fn)` | `cors()`, `express.json()` |
| Router-level | `router.use(fn)` | `auth` in tasks/stats routers |
| Built-in | – | `express.static`, `express.json` |
| Error-handling | `(err, req, res, next)` — **4 args** | ❌ **missing entirely** |

## 3.3 The missing error-handling layer

Every controller repeats:

```js
} catch (error) {
    res.status(500).json({ success:false, error:'Server error adding task' });
}
```

Three problems:
1. **The error is swallowed** — never logged. When production 500s, you have
   literally no information. This is the highest-value fix in the whole backend.
2. **Every error is a 500.** A `text` longer than `VARCHAR(500)` is a *client*
   mistake (should be 400) but surfaces as a server error. A malformed date
   string produces a Postgres `22007 invalid_input_syntax` → also 500.
3. **Duplication** — 11 near-identical blocks.

The idiomatic fix, ~40 lines total:

```js
// utils/AppError.js
class AppError extends Error {
  constructor(status, message){ super(message); this.status = status; }
}

// utils/asyncHandler.js  — removes try/catch from every controller
const asyncHandler = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

// controllers become:
exports.addTask = asyncHandler(async (req,res) => {
  const { text, targetDate } = req.body;
  if (!text) throw new AppError(400, 'text is required');
  ...
});

// server.js — LAST middleware, 4 args, after all routes
app.use((err, req, res, next) => {
  const status = err.status || 500;
  logger.error({ err, path:req.path, userId:req.user?.id, reqId:req.id });
  res.status(status).json({ success:false, error: status === 500 ? 'Internal error' : err.message });
});
```

Note the last line: **never leak internal messages/stack traces on 500s** —
that's information disclosure (OWASP A09). But *always* log them server-side
with a correlation id you also return to the client (`X-Request-Id`), so a user
can quote it in a bug report.

## 3.4 Layering: routes → controllers → (missing service) → (missing repository) → db

Current shape:

```
routes/tasks.js  ── thin, correct: URL → handler
controllers/taskController.js ── does EVERYTHING:
     HTTP parsing + validation + business rules + raw SQL + response shaping
config/db.js     ── a 3-line pool wrapper
```

Why that hurts as it grows:
- You cannot unit-test the scoring rule without spinning up Express *and* Postgres.
- The same SQL gets copy-pasted (compare `recalculateDailyScore` in
  `taskController.js` with the duplicate logic in `fix_scores.js` — they already
  drifted; the script ignores `rolled_over`).
- Swapping Postgres for anything means touching business logic.

Target shape (still one process, no over-engineering):

```
routes/          HTTP surface only
controllers/     parse req → call service → shape res      (no SQL)
services/        scoring.js, rollover.js — pure business rules (unit-testable)
repositories/    taskRepo.js, dailyLogRepo.js — all SQL lives here
config/db.js     pool + transaction helper
```

Concretely, `recalculateDailyScore` splits into a **pure function** and an I/O shell:

```js
// services/scoring.js  — zero I/O, trivially testable
function computeDayScore(tasks, dayStr, todayStr) {
  const isPast = dayStr < todayStr;
  let completed = 0, missed = 0;
  for (const t of tasks) {
    if (t.completed && t.completed_at) completed++;
    else if (!t.completed && isPast) missed++;     // rolled-over = neither
  }
  return { score: (completed - missed) * 5, completed, missed };
}
```

That single extraction makes chapter 11's test suite possible. "Functional core,
imperative shell" is the name of this pattern.

## 3.5 Transactions — the biggest correctness gap

`config/db.js` exposes only `query()`. Nothing in the app ever opens a
transaction. Look at `rollover`:

```js
for (const task of oldTasks) {
  await db.query('UPDATE tasks SET completed = true WHERE id = $1', [task.id]);   // ①
  await db.query('INSERT INTO tasks (...) VALUES (...)', [...]);                  // ②
}
for (const dateStr of affectedDates) await recalculateDailyScore(...);            // ③
```

If the process dies (or Neon hiccups) between ① and ②, that task is marked
"completed" and **no copy is created — the task silently vanishes**. Data loss
in ~15 lines of ordinary-looking code.

Two things are wrong and both have names:

**(a) No atomicity.** Fix with a transaction:

```js
// config/db.js
const withTransaction = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();          // ALWAYS — a leaked client exhausts the pool
  }
};
```

Note it must use a **single checked-out client** — `BEGIN` on one pooled
connection and `INSERT` on another is a classic bug that produces a transaction
that never commits and a connection leak.

**(b) N+1 queries.** 20 stale tasks = 41 round trips × ~40 ms to Singapore =
1.6 s. Set-based SQL does it in two statements:

```sql
WITH moved AS (
  UPDATE tasks SET completed = true
   WHERE user_id = $1 AND completed = false AND target_date < $2
  RETURNING text, COALESCE(original_date, target_date) AS orig, target_date
)
INSERT INTO tasks (user_id, text, target_date, rolled_over, original_date)
SELECT $1, text, $2, true, orig FROM moved
RETURNING *;
```

"Move work into the database engine instead of round-tripping" is one of the
highest-leverage backend skills there is.

## 3.6 ACID, isolation levels, and the read-modify-write race

`recalculateDailyScore` does: SELECT tasks → compute in JS → UPSERT log. Two
concurrent requests (two browser tabs, or a double-click) interleave like this:

```
T1 SELECT tasks (sees 3)          T2 SELECT tasks (sees 3)
T1 computes score 15              T2 computes score 15
T1 UPSERT score=15                T2 UPSERT score=15     ← one completion lost
```

This is a **lost update**. Postgres' default isolation is READ COMMITTED, which
does *not* prevent it. Your options, in increasing strength:

1. **Recompute inside SQL** (best here) — make the write atomic so there's no
   window:
   ```sql
   INSERT INTO daily_logs (user_id, log_date, score, tasks_completed, tasks_missed)
   SELECT $1, $2::date,
          (COUNT(*) FILTER (WHERE completed AND completed_at IS NOT NULL)
         - COUNT(*) FILTER (WHERE NOT completed AND $2::date < $3::date)) * 5,
          COUNT(*) FILTER (WHERE completed AND completed_at IS NOT NULL),
          COUNT(*) FILTER (WHERE NOT completed AND $2::date < $3::date)
     FROM tasks WHERE user_id = $1 AND target_date = $2::date
   ON CONFLICT (user_id, log_date) DO UPDATE
     SET score = EXCLUDED.score, tasks_completed = EXCLUDED.tasks_completed,
         tasks_missed = EXCLUDED.tasks_missed;
   ```
2. **Pessimistic lock** — `SELECT ... FOR UPDATE` on the `daily_logs` row first.
3. **Optimistic concurrency** — add a `version` column, `WHERE version = $n`,
   retry on 0 rows affected.
4. **SERIALIZABLE isolation** — correct but you must handle `40001` retries.

Know all four; pick #1 because it also removes a round trip.

### ACID in one table

| Property | Meaning | Where Hustle relies on it |
|---|---|---|
| **A**tomicity | all-or-nothing | ❌ rollover needs it and doesn't have it |
| **C**onsistency | constraints always hold | `UNIQUE(user_id, log_date)`, FK to users |
| **I**solation | concurrent txns don't corrupt each other | ⚠️ lost update above |
| **D**urability | committed = survives crash | Neon WAL + replicas |

## 3.7 Idempotency

An operation is **idempotent** if doing it twice equals doing it once. Critical
for anything a client may retry (network flake, double click, React StrictMode).

| Endpoint | Idempotent? | Notes |
|---|---|---|
| `GET /tasks` | ✅ | reads always are |
| `POST /tasks` | ❌ | two clicks = two tasks (arguably fine for a to-do) |
| `PATCH /:id/complete` | ❌ **toggles** | replaying it un-completes! Should be `PUT {completed:true}` |
| `DELETE /:id` | ✅ (2nd → 404) | fine |
| `POST /rollover` | ⚠️ | guarded by `completed=false AND target_date<today`, so a *sequential* replay is safe, but two **concurrent** calls both read the same rows → **duplicate tasks**. Open two tabs and you'll see it. |
| `POST /plan-tomorrow` | ✅ | upsert to a constant `true` |

Fixes: make complete a `PUT` with an explicit desired state, and give rollover
either a DB-level guard (`UNIQUE(user_id, text, target_date)` partial index) or
an advisory lock:

```js
await client.query('SELECT pg_advisory_xact_lock($1)', [userId]);  // serialise per user
```

## 3.8 The boot sequence and its hidden problem

```js
const schema = fs.readFileSync('db/schema.sql');
await db.query(schema);        // run DDL on EVERY boot
app.listen(PORT);
```

It works (everything is `IF NOT EXISTS`) and it's a lovely zero-dependency trick
for a solo project. But:

- **It cannot evolve.** Adding a column means editing `schema.sql` in a way
  `IF NOT EXISTS` can't express, and no record exists of what's been applied.
- **Race on scale-out.** Two instances booting together both run `CREATE INDEX`
  → one gets a duplicate-object error → `process.exit(1)` → crash loop.
- **The app's DB user needs DDL rights forever**, violating least privilege.

Migration tooling (`node-pg-migrate`, Flyway, Prisma Migrate) solves all three:
ordered, versioned, recorded in a `migrations` table, run as a **separate
deploy step** with a **different, privileged credential**. Chapter 09 details it.

Also missing: **graceful shutdown**. On deploy, Render sends `SIGTERM`; Node
exits immediately, killing in-flight requests and pooled connections.

```js
const server = app.listen(PORT);
for (const sig of ['SIGTERM','SIGINT']) process.on(sig, async () => {
  server.close(async () => { await pool.end(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();   // force-quit backstop
});
process.on('unhandledRejection', err => { logger.fatal(err); process.exit(1); });
```

## 3.9 Configuration and the 12-factor app

`require('dotenv').config({ path: __dirname + '/.env' })` loads `DATABASE_URL`
and `JWT_SECRET` from a gitignored file locally; Render injects real env vars in
production. That's **factor III (config in the environment)** — correct.

What's missing is **fail-fast validation**. If `JWT_SECRET` is undefined,
`jwt.sign` throws at the first login, not at boot — you ship a broken deploy and
learn about it from a user. Validate at startup:

```js
const REQUIRED = ['DATABASE_URL','JWT_SECRET'];
const missing = REQUIRED.filter(k => !process.env[k]);
if (missing.length) { console.error('Missing env:', missing.join(', ')); process.exit(1); }
if (process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET too short');
```

There is also no `.env.example`, so a new contributor has no idea what to set.
(Added in this PR.)

## 3.10 Observability: logs, metrics, traces

Currently: `console.log` twice at boot, and errors thrown away. The three pillars:

- **Logs** — discrete events. Use structured JSON (`pino`), one line per request
  with method, path, status, duration, userId, requestId. `console.log` of
  strings is unqueryable.
- **Metrics** — aggregated numbers over time (p50/p95/p99 latency, RPS, error
  rate, pool saturation). `prom-client` + `/metrics` is 15 lines.
- **Traces** — one request's journey across services (OpenTelemetry). Overkill
  for a monolith, essential once you add a queue or a second service.

The one number that matters most for Hustle today: **p95 latency of
`/api/tasks/rollover`**, because it's the N+1 loop that runs on every page load.

## 3.11 Backend level-up path

| Stage | Change |
|---|---|
| 1 | Central error middleware + `pino` structured logging + request ids |
| 2 | Input validation (zod) at every handler boundary |
| 3 | `withTransaction` helper; wrap rollover; set-based SQL |
| 4 | Extract `services/` (pure) + `repositories/` (SQL) |
| 5 | Migrations replace boot-time DDL; graceful shutdown; `/healthz` |
| 6 | Rate limiting, helmet, strict CORS (chapter 07) |
| 7 | Metrics endpoint + alerting; then, only if needed, a job queue (chapter 10) |

---
**Prev:** [02 — Frontend](02-frontend.md) · **Next:** [04 — Data Layer](04-data-layer.md)
