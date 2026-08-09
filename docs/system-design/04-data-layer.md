# 04 — The Data Layer

Files: `server/db/schema.sql`, `server/config/db.js`

## 4.1 The schema as it stands

```sql
users(       id SERIAL PK, username VARCHAR(50) UNIQUE NOT NULL,
             email VARCHAR(255) UNIQUE NOT NULL, password VARCHAR(255) NOT NULL,
             created_at TIMESTAMP DEFAULT NOW() )

tasks(       id SERIAL PK, user_id INT REFERENCES users(id) ON DELETE CASCADE,
             text VARCHAR(500) NOT NULL, target_date DATE NOT NULL,
             completed BOOLEAN DEFAULT FALSE, rolled_over BOOLEAN DEFAULT FALSE,
             original_date DATE NULL, created_at TIMESTAMP DEFAULT NOW(),
             completed_at TIMESTAMP NULL )

daily_logs(  id SERIAL PK, user_id INT REFERENCES users(id) ON DELETE CASCADE,
             log_date DATE NOT NULL, score INT DEFAULT 0,
             tasks_completed INT DEFAULT 0, tasks_missed INT DEFAULT 0,
             next_day_planned BOOLEAN DEFAULT FALSE,
             UNIQUE(user_id, log_date) )
```

ER diagram:

```
users 1 ──────< tasks        (one user, many tasks)
      1 ──────< daily_logs   (one user, one log per date — enforced by UNIQUE)
```

For ~2,000 lines of app this is a genuinely competent schema: correct foreign
keys, cascade deletes, a natural-key uniqueness constraint, and two covering
indexes. Below is what's right, what's subtly wrong, and the theory behind each.

## 4.2 Normalization — the rules, and where Hustle deliberately breaks them

- **1NF** — atomic column values, no repeating groups. ✅
- **2NF** — no partial dependency on part of a composite key. ✅ (all keys are
  single-column surrogates).
- **3NF** — no transitive dependency: non-key columns depend on *the key, the
  whole key, and nothing but the key*. ⚠️ **`daily_logs` violates this on
  purpose**: `score`, `tasks_completed`, `tasks_missed` are all *derivable* by
  aggregating `tasks`.

That's **intentional denormalisation**, and it's the right call. Compare:

| | Compute on read | Store aggregate (chosen) |
|---|---|---|
| Heatmap query | 365-day GROUP BY over all tasks, every load | one indexed range scan |
| Write cost | zero | recompute on every task mutation |
| Failure mode | slow | **can drift out of sync with reality** |

The drift risk is real — `fix_scores.js` exists precisely because the aggregates
went wrong and had to be rebuilt. That is the eternal denormalisation tax: *you
now own consistency*. Mitigations, in order of maturity:

1. Keep `fix_scores.js`-style **recomputation as a repair job** (you have this).
2. Make recomputation a **single atomic SQL statement** (chapter 03 §3.6) so it
   can't interleave badly.
3. Move it to a **database trigger** on `tasks` so it's impossible to forget:
   ```sql
   CREATE TRIGGER trg_recalc AFTER INSERT OR UPDATE OR DELETE ON tasks
   FOR EACH ROW EXECUTE FUNCTION recalc_daily_log();
   ```
   (Trade-off: business logic hidden in the DB, harder to test/deploy.)
4. Or drop the table and use a **materialised view** refreshed periodically —
   simplest correctness story, staler data.

Know all four and be able to argue for one.

## 4.3 Data types — the choices that caused real bugs

### `DATE` vs `TIMESTAMP` vs `TIMESTAMPTZ`

```
DATE         2026-08-09              no time, no zone  → tasks.target_date
TIMESTAMP    2026-08-09 14:03:22     time, NO zone     → created_at, completed_at
TIMESTAMPTZ  2026-08-09 14:03:22+00  stored as UTC, rendered in session zone
```

`created_at TIMESTAMP DEFAULT NOW()` stores a **zoneless** wall-clock string. If
your server is UTC and you later read it in IST, nothing tells you which zone it
meant. **`TIMESTAMPTZ` is almost always the correct choice** for "when did this
happen" columns; `DATE` is correct for "which calendar day does this belong to"
(`target_date`, `log_date`) because that genuinely has no time component.

Rule of thumb: *instants* → `TIMESTAMPTZ`. *Calendar days as the user perceives
them* → `DATE` + a stored user timezone. Hustle got the second half right and
the first half wrong-but-harmless.

### The pg DATE type parser — the fix behind commit `1d338a6`

```js
types.setTypeParser(1082, val => val);   // 1082 = DATE OID
```

This is worth understanding deeply because it's the root cause of five bug-fix
commits. Postgres sends every value on the wire as text plus a **type OID**. The
`pg` driver looks up a parser per OID. By default OID 1082 (`DATE`) is parsed
into a JS `Date` at **UTC midnight**. Then:

```js
new Date('2026-08-09')            // 2026-08-09T00:00:00.000Z
  .toISOString().split('T')[0]    // '2026-08-09'  ✅ on a UTC server
// but if you ever build the string from LOCAL parts in UTC+5:30 you get 05:30,
// and in UTC-5 you get the PREVIOUS day → the whole heatmap shifts by one column
```

Overriding the parser to return the raw `'YYYY-MM-DD'` string means dates are
never converted, never shifted, and are directly comparable with `<`/`>` (ISO
8601 sorts lexicographically — that's *why* `dateStr < todayStr` works in
`recalculateDailyScore`). Excellent fix; the comment in `db.js` explaining it is
exactly the kind of comment worth writing.

Related: `BIGINT` (OID 20) is parsed as a **string** by default to avoid
precision loss (JS numbers are IEEE-754 doubles, safe to 2^53). That's why
`getSummary` must call `parseInt(sumResult.rows[0].total_score)` — `SUM()`
returns `bigint`. Good catch by whoever wrote it.

### Other type notes

- `password VARCHAR(255)` holding a bcrypt hash — bcrypt output is always exactly
  60 chars (`$2a$10$` + 22 salt + 31 hash). `CHAR(60)` would document intent, but
  255 leaves room to migrate to argon2. Fine.
- `text VARCHAR(500)` — Postgres has **no performance benefit** from length-capped
  `varchar` over `TEXT`; the limit is a constraint, not an optimisation. Keep it
  as a constraint, but **also validate in the app** so users get a 400, not a 500.
- `SERIAL` is legacy; modern Postgres prefers `GENERATED ALWAYS AS IDENTITY`.
  Sequential integer ids are also **enumerable** (`/api/tasks/1,2,3…`) — safe here
  only because every query filters by `user_id` (see §4.7). UUIDv7 avoids
  enumeration while staying index-friendly.

## 4.4 Indexes — how they work and whether these are the right ones

A B-tree index is a balanced, sorted tree: O(log n) lookup instead of O(n) scan,
at the cost of extra storage and slower writes (every INSERT/UPDATE maintains
every index).

```sql
CREATE INDEX idx_tasks_user_id_target_date ON tasks(user_id, target_date);
CREATE INDEX idx_daily_logs_user_id_log_date ON daily_logs(user_id, log_date);
```

**Column order matters.** A composite index on `(a, b)` serves
`WHERE a = ?`, `WHERE a = ? AND b = ?`, and `WHERE a = ? ORDER BY b` — but *not*
`WHERE b = ?` alone (leftmost-prefix rule). Both indexes here lead with
`user_id`, which is exactly right because **every single query in the app filters
by `user_id`**.

Query-by-query:

| Query | Index used | Verdict |
|---|---|---|
| `tasks WHERE user_id AND target_date` | `idx_tasks_user_id_target_date` | ✅ perfect |
| `tasks WHERE user_id AND completed=false AND target_date < today` (rollover) | same, then filter | ✅ good; a partial index `WHERE completed = false` would be even tighter |
| `daily_logs WHERE user_id AND EXTRACT(YEAR FROM log_date) = $2` | ⚠️ **index NOT usable** | see below |
| `daily_logs WHERE user_id` (summary) | ✅ | fine |
| `users WHERE email = $1` | unique constraint's implicit index | ✅ |

### The one real indexing bug

```sql
WHERE user_id = $1 AND EXTRACT(YEAR FROM log_date) = $2
```

Wrapping an indexed column in a **function makes the predicate
non-sargable** — Postgres can seek on `user_id` but must then evaluate
`EXTRACT()` for every one of that user's rows. Rewrite as a range:

```sql
WHERE user_id = $1 AND log_date >= make_date($2,1,1) AND log_date < make_date($2+1,1,1)
```

Now it's a pure index range scan. (Alternative: an expression index
`ON daily_logs(user_id, EXTRACT(YEAR FROM log_date))`, but the range rewrite is
free and better.) At 365 rows/user nobody notices; the *habit* is what matters —
this exact mistake on a 50M-row table is a production outage.

### Learn to read a plan

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM tasks WHERE user_id = 1 AND target_date = '2026-08-09';
```

Look for `Index Scan` (good) vs `Seq Scan` (bad on big tables), the ratio of
`rows estimated` to `rows actual` (bad estimates ⇒ run `ANALYZE`), and
`shared read` (disk) vs `shared hit` (cache).

### Missing constraints worth adding

```sql
ALTER TABLE tasks ALTER COLUMN user_id SET NOT NULL;         -- currently nullable!
ALTER TABLE tasks ADD CONSTRAINT text_not_blank CHECK (length(btrim(text)) > 0);
ALTER TABLE tasks ADD CONSTRAINT completed_at_consistency
  CHECK (completed_at IS NULL OR completed);                 -- can't be done-at without done
CREATE INDEX idx_tasks_open ON tasks(user_id, target_date) WHERE completed = false;
```

`user_id` being nullable means an orphan task row is legal. Constraints are the
cheapest bugs you will ever prevent: the database enforces them even when a
future script (or `fix_scores.js`) forgets to.

## 4.5 Connection pooling

```js
const pool = new Pool({ connectionString: process.env.DATABASE_URL,
                        ssl: { rejectUnauthorized: false } });
```

**Why pool at all?** Opening a Postgres connection costs a TCP handshake + TLS
handshake + auth + backend process fork on the server — tens of milliseconds and
several MB of server RAM. Postgres' `max_connections` is a hard, small number
(often 100). A pool keeps N warm connections and hands them out.

`pg`'s defaults: `max: 10`, `idleTimeoutMillis: 10000`, `connectionTimeoutMillis: 0`
(**wait forever**). That last one is dangerous: if the pool is exhausted,
requests hang indefinitely instead of failing fast. Recommended explicit config:

```js
new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,      // fail fast, don't queue forever
  statement_timeout: 10_000,           // kill runaway queries server-side
  ssl: { rejectUnauthorized: true, ca: process.env.PG_CA_CERT },
});
pool.on('error', err => logger.error({ err }, 'idle client error'));
```

**Pool sizing math:** `max` × number of instances must stay under the DB's
`max_connections`. Two Render instances × 10 = 20 connections for a workload that
needs maybe 3. For serverless/many-instance deployments you add **PgBouncer** (or
Neon's built-in pooler — note the `-pooler` in the Neon hostname, which means
you're already using it) to multiplex thousands of client connections onto few
server ones. Caveat: transaction-mode pooling breaks session state and prepared
statements — a classic production surprise.

**`rejectUnauthorized: false` is a security bug**, not a config nicety: it
disables certificate verification, so the TLS channel is encrypted but
**unauthenticated** — a MITM with any self-signed cert can read every query and
your credentials. Neon publishes a CA; use it. See chapter 07.

## 4.6 The `pg` client and SQL injection

```js
db.query('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id, req.user.id]);
```

Every query in this codebase is **parameterised**. This is the single best
security property of the repo, and it's worth knowing *why* it works:

Parameterised queries are not string escaping. The driver sends the SQL text and
the parameter values in **separate protocol messages** (Parse/Bind). The planner
compiles the statement *before* it ever sees the data, so a value like
`1; DROP TABLE users--` can only ever be compared as a literal string — it cannot
become syntax. Escaping can be defeated by encoding tricks; separation cannot.

The one place that would break: `db.query(schema)` at boot passes a whole file as
SQL. That's fine (the file isn't user input) but it's the pattern to be paranoid
about — and note that only `pg`'s **simple query protocol** allows multiple
statements separated by `;`, which is exactly the mechanism SQL injection abuses.
Parameterised queries use the extended protocol and *cannot* run two statements.

**Also missing:** `getTasks` passes `req.query.date` straight into a `DATE`
comparison. `?date=banana` → Postgres error `22007` → unhandled → 500. Not an
injection, but a validation gap that turns a client error into a server error
(and pollutes your error rate metrics).

## 4.7 Authorization at the data layer (IDOR)

The most common API vulnerability in the world is **IDOR** — Insecure Direct
Object Reference: `/api/tasks/42` returning someone else's task 42.

Hustle defends correctly, everywhere:

```js
SELECT * FROM tasks WHERE id = $1 AND user_id = $2      // ← the AND is the entire defence
```

Never `WHERE id = $1` alone. Every read and write is scoped by `req.user.id`,
which comes from the **verified JWT**, never from the request body. That's the
right shape: *the identity used for authorization must come from a
cryptographically verified source, never from client-supplied data.*

The industrial-strength version of this is **Row-Level Security**:

```sql
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY tasks_owner ON tasks
  USING (user_id = current_setting('app.user_id')::int);
-- then per request:  SET LOCAL app.user_id = '42';
```

Now the database itself refuses cross-tenant reads even if a future developer
forgets the `AND`. This is how multi-tenant SaaS (and Supabase) works.

## 4.8 Growth: what breaks at each scale

| Scale | Rows in `tasks` | What breaks first | Fix |
|---|---|---|---|
| 1 user (today) | ~10³ | nothing | – |
| 1k users | ~10⁶ | `EXTRACT(YEAR)` scan; N+1 rollover | sargable predicates, set-based SQL |
| 100k users | ~10⁸ | full-table `SUM(score)` per page load; pool exhaustion | cache summary in `users`, PgBouncer, read replica for heatmap |
| 10M users | ~10¹⁰ | single-writer Postgres | partition `tasks` by month (`PARTITION BY RANGE (target_date)`), shard by `user_id`, archive cold years to object storage |

Note that `user_id` is the natural **shard key** here: every query already
filters by it, and no query ever joins across users. That's an unusually clean
sharding story — worth recognising, because most apps aren't so lucky.

## 4.9 Backups, retention, and the things nobody thinks about until they matter

- **PITR (point-in-time recovery)** — Neon keeps a WAL history; know your window
  (free tier is short) and how to branch from a timestamp.
- **A backup you have never restored is not a backup.** Practise it once.
- **`ON DELETE CASCADE`** means deleting a user silently destroys all their
  tasks and logs. For a personal tracker that's desirable; under GDPR-style
  "right to erasure" it's also *required*. But consider **soft deletes**
  (`deleted_at TIMESTAMPTZ`) if you ever want undo.
- **Data export** — users should be able to get their data out (add-on #8).

---
**Prev:** [03 — Backend](03-backend.md) · **Next:** [05 — Domain Logic](05-domain-logic.md)
