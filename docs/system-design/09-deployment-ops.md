# 09 — Deployment & Operations

## 9.1 How Hustle deploys today

```
git push origin main
   ↓  (Render webhook)
Render clones the repo
   ↓  build:  npm run build   →  cd server && npm install
   ↓  start:  npm start       →  node server/server.js
   ↓  container starts, reads $PORT, $DATABASE_URL, $JWT_SECRET
   ↓  server.js runs schema.sql, then app.listen($PORT)
   ↓  Render's edge routes hustle.onrender.com → this container
```

The root `package.json` exists purely to give Render those two commands
(commit `92d5846`). Simple, and it works. Everything below is about making it
*safe*, *observable*, and *repeatable*.

## 9.2 The 12-factor scorecard

| # | Factor | Hustle |
|---|---|---|
| I | Codebase — one repo, many deploys | ✅ |
| II | Dependencies explicitly declared | ⚠️ no root lockfile; `npm install` not `npm ci` |
| III | Config in the environment | ✅ (but 🔴 one secret hardcoded — chapter 07 §7.1) |
| IV | Backing services as attached resources | ✅ `DATABASE_URL` |
| V | Strictly separate build and run | ⚠️ DDL runs at *run* time |
| VI | Processes are stateless & share-nothing | ✅ JWT, no local state |
| VII | Port binding | ✅ `process.env.PORT` |
| VIII | Concurrency via the process model | ✅ possible (statelessness enables it) |
| IX | Disposability — fast start, **graceful shutdown** | ❌ no SIGTERM handling |
| X | Dev/prod parity | ❌ no local Postgres story, no README, no `.env.example` |
| XI | Logs as event streams to stdout | ⚠️ two `console.log`s; errors discarded |
| XII | Admin processes as one-offs | ⚠️ `fix_scores.js` exists but hardcodes creds |

Factors V, IX, X, XI are the actionable ones. Each is small.

## 9.3 Database migrations — replacing boot-time DDL

Today (`server.js:35`): read `schema.sql`, execute on every boot. Chapter 03 §3.8
covers why that can't evolve and races on scale-out. The replacement:

```bash
npm i -D node-pg-migrate
npx node-pg-migrate create add-task-status
```

```js
// migrations/1723200000000_add-task-status.js
exports.up = pgm => {
  pgm.addColumn('tasks', { status: { type: 'text', notNull: true, default: 'open' } });
  pgm.addConstraint('tasks','status_valid',"CHECK (status IN ('open','done','rolled','cancelled'))");
};
exports.down = pgm => pgm.dropColumn('tasks','status');
```

Rules that separate juniors from seniors here:

1. **Migrations run as a deploy step, not on app boot** (Render: "Pre-Deploy
   Command"). Exactly once, with a privileged credential; the runtime role keeps
   only DML rights.
2. **Every migration is forward-only in production.** Write `down` for local dev,
   but never rely on it at 3 a.m. — roll *forward* with a new migration.
3. **Expand → migrate → contract** for zero-downtime schema changes. Renaming
   `text` → `title` while old code is still running:
   ```
   1. add `title`, dual-write both columns              (old + new code both work)
   2. backfill `title` from `text` in batches
   3. deploy code that reads `title`
   4. stop writing `text`
   5. drop `text`                                       (a later deploy)
   ```
   Never do a rename in one step — during a rolling deploy, both versions run
   simultaneously.
4. **Beware locks.** `ALTER TABLE ... ADD COLUMN NOT NULL DEFAULT` rewrites the
   whole table on old Postgres and takes an ACCESS EXCLUSIVE lock; `CREATE INDEX`
   blocks writes unless you use `CREATE INDEX CONCURRENTLY`. Always set
   `lock_timeout` and `statement_timeout` in migrations.
5. **Backfills are batched jobs**, not part of the migration transaction.

## 9.4 Health checks, readiness, and zero-downtime deploys

Missing entirely. Add:

```js
app.get('/healthz', (req,res) => res.status(200).send('ok'));           // liveness: is the process alive?
app.get('/readyz', async (req,res) => {                                  // readiness: can it serve traffic?
  try { await db.query('SELECT 1'); res.json({ ok:true, version: process.env.GIT_SHA }); }
  catch { res.status(503).json({ ok:false }); }
});
```

The distinction matters: a **liveness** failure should restart the container; a
**readiness** failure should only remove it from the load balancer (the DB may
just be briefly unavailable — restarting won't help and a restart loop makes it
worse). Kubernetes formalises this; every platform has the same idea.

Combine with graceful shutdown (chapter 03 §3.8) and you get zero-downtime
rolling deploys: new instance boots → passes readiness → LB shifts traffic →
old instance gets SIGTERM → stops accepting, finishes in-flight requests, closes
the pool, exits.

## 9.5 Logging that is actually useful

```js
const pino = require('pino');
const logger = pino({ level: process.env.LOG_LEVEL ?? 'info',
  redact: ['req.headers.authorization','req.body.password'] });   // never log secrets

app.use((req,res,next) => {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  const t0 = process.hrtime.bigint();
  res.on('finish', () => logger.info({
    reqId: req.id, method: req.method, path: req.path, status: res.statusCode,
    ms: Number(process.hrtime.bigint() - t0) / 1e6, userId: req.user?.id,
  }, 'request'));
  next();
});
```

Why structured JSON: `console.log('user logged in')` is unsearchable.
`{"level":30,"userId":42,"event":"login"}` lets you query
"all failed logins for user 42 in the last hour" in any log platform.

Levels: `fatal` (about to exit) / `error` (needs a human) / `warn` (suspicious) /
`info` (business events) / `debug` (dev only). **Never log** passwords, tokens,
full JWTs, or connection strings — redaction must be configured, not remembered.

Add error tracking (Sentry, free tier) for stack traces with breadcrumbs, and
uptime monitoring (UptimeRobot/Better Stack) hitting `/healthz` — because on
Render's free tier your service **spins down after inactivity** and the next
visitor waits ~30 s for a cold start. That's the single biggest UX problem in
production today and a ping every 10 minutes fixes it (or upgrade the plan).

## 9.6 What to monitor, and what to alert on

**The four golden signals** (Google SRE):

| Signal | For Hustle |
|---|---|
| **Latency** | p50/p95/p99 per endpoint — watch `/api/tasks/rollover` (N+1) |
| **Traffic** | requests/min, active users/day |
| **Errors** | 5xx rate, unhandled rejections, DB errors |
| **Saturation** | event-loop lag, memory, pg pool `waitingCount` |

Alert on **symptoms users feel** (5xx rate > 1% for 5 min, p95 > 2 s, health
check failing), not on causes (CPU 80% is not an incident by itself). Every alert
that isn't actionable trains you to ignore alerts.

## 9.7 Environments and secret management

Today there is one environment: production. Minimum viable maturity:

```
local  → docker-compose Postgres, .env from .env.example, seeded fake data
staging→ Render preview env + a Neon branch (Neon branches are copy-on-write — perfect for this)
prod   → protected branch, migrations gated, alerts on
```

Neon's branching is genuinely useful here: every PR can get a full copy-on-write
copy of the production database, so migrations get tested against real data
shapes before they touch prod.

Secrets ladder: `.env` → platform env vars → secret manager with rotation and
audit. Whatever you use, **rotate on a schedule and after every suspected leak**,
and make sure rotation doesn't require a code change (that's why the value must
come from the environment).

## 9.8 Backup and disaster recovery

Define two numbers before you need them:

- **RPO** (Recovery Point Objective) — how much data may I lose? Neon PITR gives
  you seconds-to-minutes within the retention window.
- **RTO** (Recovery Time Objective) — how long may recovery take?

Then write a one-page runbook: *"Database corrupted: create a Neon branch from
timestamp T, verify row counts, repoint `DATABASE_URL`, redeploy."* Practise it
once. A backup you have never restored is a hypothesis, not a backup.

Also: `fix_scores.js` is a **data-repair runbook in code form** — that's a good
instinct. Make it safe: read the connection string from `process.env`, add a
`--dry-run` flag that prints the diff without writing, and log what it changed.

## 9.9 Containerising (optional but educational)

```dockerfile
# syntax=docker/dockerfile:1
FROM node:20-alpine AS deps
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY . .
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node","server/server.js"]
```

Concepts worth extracting: **layer caching** (copy `package*.json` before the
source so `npm ci` is only re-run when dependencies change), **multi-stage
builds** (build tools don't ship to production), **non-root user**, **`npm ci`
not `npm install`** (respects the lockfile exactly), and a **`.dockerignore`**
so `node_modules` and `.env` never enter the image.

## 9.10 Ops checklist

```
🔴 rotate the leaked credential; enable secret scanning
🔴 structured logging + error tracking (you are currently flying blind)
🟠 /healthz + /readyz; uptime ping (also defeats free-tier cold starts)
🟠 graceful SIGTERM shutdown; unhandledRejection handler
🟠 migrations as a deploy step; drop boot-time DDL
🟡 root lockfile + npm ci; pin dependency versions
🟡 staging environment on a Neon branch
🟡 README + .env.example so the project is reproducible (added in this PR)
🟢 metrics endpoint, dashboards, alerts on the four golden signals
🟢 documented restore runbook, practised once
```

---
**Prev:** [08 — Networking](08-networking.md) · **Next:** [10 — Scaling](10-scaling.md)
