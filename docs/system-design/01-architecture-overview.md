# 01 — Architecture Overview

## 1.1 What "architecture" actually means

Architecture is the set of decisions that are **expensive to change later**.
Choosing `let` vs `const` is not architecture. Choosing "the browser talks to one
Node process which talks to one Postgres" *is* — reversing it means rewriting
everything.

For Hustle the architecturally significant decisions are:

| Decision | What was chosen | Alternative | Consequence |
|---|---|---|---|
| Rendering | Client-side rendering (CSR) | Server-side rendering | Fast navigation, bad SEO, blank first paint |
| API style | REST over JSON | GraphQL / RPC / tRPC | Simple, but over/under-fetching (heatmap pulls a whole year) |
| Session model | Stateless JWT | Server-side sessions | Horizontally scalable, but **cannot revoke a token** |
| Persistence | Relational (Postgres) | Document DB | Strong consistency + easy aggregates; needs migrations |
| Deployment | One monolith process | Microservices | Trivial to reason about; single point of failure |
| Build | No bundler, raw `<script>` tags | Vite/Webpack | Zero tooling; 5 blocking requests, no tree-shaking |

None of these are wrong for a personal tracker. Architecture is always
*"right for what constraints?"* — and here the constraints are one developer,
free-tier hosting, and a handful of users.

## 1.2 The classic three-tier model

```
┌──────────────────── PRESENTATION TIER ────────────────────┐
│  public/index.html · css/style.css                        │
│  js/app.js  (bootstrap, session, toasts, midnight timer)  │
│  js/auth.js (login/signup forms)                          │
│  js/tasks.js (task CRUD + score badge)                    │
│  js/heatmap.js (year grid + day detail panel)             │
│  js/api.js  (fetch wrapper, token handling)               │
└───────────────────────────┬───────────────────────────────┘
                            │ HTTP/JSON, Authorization: Bearer <jwt>
┌───────────────────────────▼─── APPLICATION TIER ──────────┐
│  server/server.js         process bootstrap, static files │
│  server/routes/*.js       URL → controller mapping        │
│  server/middleware/auth.js  JWT verification gate         │
│  server/controllers/*.js  business logic + SQL            │
│  server/config/db.js      pg Pool + DATE type parser      │
└───────────────────────────┬───────────────────────────────┘
                            │ Postgres wire protocol over TLS
┌───────────────────────────▼──────── DATA TIER ────────────┐
│  Neon Postgres:  users · tasks · daily_logs               │
│  server/db/schema.sql  (executed on every boot)           │
└───────────────────────────────────────────────────────────┘
```

**Why tiers matter:** each tier can be scaled, secured, and replaced
independently. You could swap vanilla JS for React and the other two tiers would
not notice, because the contract between them is the HTTP API, not shared code.

The one place Hustle **violates** the tier boundary is that
`server.js` also serves the static frontend (line 23). In production you would
normally put the frontend on a CDN. It's a deliberate simplification: one
deployable, no CORS, no second bill.

## 1.3 The complete lifecycle of one click

Follow "user ticks a checkbox" all the way down and back. This single trace
touches every concept in the rest of the guide.

```
 1. USER EVENT
    Browser fires a `change` event on <input type=checkbox>.
    Handler is bound in tasks.js renderTask() (one closure per task).

 2. CLIENT LOGIC
    window.API.patch(`/api/tasks/${task.id}/complete`, { todayDate })
    api.js builds headers: Content-Type + Authorization: Bearer <token>
    Token is read from localStorage.

 3. DNS
    hustle.onrender.com → recursive resolver → root → .com TLD → Render's
    authoritative NS → CNAME/A record → IP. Cached per TTL at OS + browser.

 4. TCP
    3-way handshake SYN → SYN/ACK → ACK. ~1 RTT. Reused via keep-alive for
    subsequent calls.

 5. TLS
    ClientHello (SNI = hustle.onrender.com, cipher list, ALPN h2/http1.1)
    → ServerHello + certificate chain → key exchange (ECDHE) → Finished.
    TLS 1.3 = 1 RTT, or 0-RTT on resumption. Now the channel is encrypted
    and the server is authenticated.

 6. EDGE / LOAD BALANCER
    Render terminates TLS at its edge proxy, adds X-Forwarded-For /
    X-Forwarded-Proto, and forwards plaintext HTTP over its internal network
    to your container's $PORT.

 7. NODE ACCEPTS
    libuv's event loop gets a readable socket → Node parses the HTTP request
    → emits 'request' → Express's app(req,res) runs.

 8. MIDDLEWARE CHAIN (server.js order matters!)
    cors()             → sets Access-Control-Allow-Origin: *
    express.json()     → reads the body stream, JSON.parse → req.body
    router match       → /api/tasks → routes/tasks.js
    auth middleware    → jwt.verify(token, JWT_SECRET) → req.user = payload
                         (fails ⇒ 401 and the chain stops here)
    taskController.completeTask

 9. BUSINESS LOGIC
    SELECT the task WHERE id=$1 AND user_id=$2   ← authorization check!
    toggle completed, set completed_at
    UPDATE tasks ...
    recalculateDailyScore(user, task.target_date, clientToday)
      → SELECT all tasks for that date
      → count completed / missed
      → INSERT ... ON CONFLICT DO UPDATE into daily_logs  (an "upsert")

10. DATABASE
    Each db.query() checks out a pooled TCP+TLS connection to Neon in
    ap-southeast-1, sends a parameterised (prepared) statement, Postgres
    plans it, hits the idx_tasks_user_id_target_date B-tree index, returns
    rows, connection returns to the pool.

11. RESPONSE
    res.json({success,data}) → Express sets Content-Type, serialises,
    writes to the socket → through Render's proxy → TLS records → TCP
    segments → browser.

12. CLIENT RE-RENDER
    api.js resolves the promise → tasks.js toggles a CSS class,
    shows a toast, calls updateScore() (GET /api/stats/summary) and
    Heatmap.refresh() (GET /api/stats/heatmap?year=YYYY).
    → 2 more full round trips for one checkbox click.
```

Take note of step 12: **one user action costs three HTTP round trips.** That is
the single easiest performance win in the app (see chapter 10 — have the mutation
endpoint return the new score in its response).

## 1.4 Request/response contract

Every endpoint returns the same envelope, which is a genuinely good decision:

```jsonc
{ "success": true,  "data": ... }
{ "success": false, "error": "human readable string" }
```

Full API surface:

| Method | Path | Auth | Body / Query | Returns |
|---|---|---|---|---|
| POST | `/api/auth/signup` | – | `{username,email,password}` | `{token,user}` |
| POST | `/api/auth/login` | – | `{email,password}` | `{token,user}` |
| GET | `/api/auth/me` | JWT | – | user row |
| GET | `/api/tasks?date=YYYY-MM-DD` | JWT | – | task[] |
| POST | `/api/tasks` | JWT | `{text,targetDate,todayDate}` | task |
| PATCH | `/api/tasks/:id/complete` | JWT | `{todayDate}` | task (toggled) |
| DELETE | `/api/tasks/:id` | JWT | `{todayDate}` | `{id}` |
| POST | `/api/tasks/rollover` | JWT | `{todayDate}` | new task[] |
| GET | `/api/stats/heatmap?year=YYYY` | JWT | – | daily_log[] |
| GET | `/api/stats/summary` | JWT | – | `{totalScore,currentStreak,bestStreak}` |
| POST | `/api/stats/plan-tomorrow` | JWT | `{todayDate}` | message |

### REST maturity (Richardson model)

- **Level 0** — one endpoint, RPC in a tunnel. ❌
- **Level 1** — resources (`/tasks`, `/stats`). ✅ Hustle is here…
- **Level 2** — proper verbs + status codes. ✅ mostly here too (GET/POST/PATCH/DELETE, 200/201/400/401/404/500).
- **Level 3** — HATEOAS (responses link to next actions). ❌ (almost nobody does this).

Two smells worth naming:
- `POST /api/tasks/rollover` and `POST /api/stats/plan-tomorrow` are **RPC verbs
  wearing a REST costume**. A purist would model them as
  `POST /api/task-rollovers` (creating a rollover resource) and
  `PUT /api/daily-logs/2026-08-09 {nextDayPlanned:true}`. Pragmatically, verbs
  are fine — but know that you made the trade.
- `DELETE` with a request body (`{todayDate}`) is legal-but-discouraged; some
  proxies and HTTP clients drop DELETE bodies. Use a query param instead.

## 1.5 Data flow diagram (who writes what)

```
                 addTask ─┐
              completeTask ├──► tasks table ──┐
               deleteTask ─┘                  │
                                              ├─► recalculateDailyScore()
                 rollover ──► tasks (bulk) ───┘        │
                                                       ▼
             planTomorrow ────────────────────► daily_logs (score,
                                                 tasks_completed,
                                                 tasks_missed,
                                                 next_day_planned)
                                                       │
                                     ┌─────────────────┴────────────┐
                                     ▼                              ▼
                          GET /stats/heatmap             GET /stats/summary
                          (year grid colours)         (total score, streaks)
```

`daily_logs` is a **derived/denormalised aggregate table** — a precomputed
materialised view maintained by application code. That is a real system-design
pattern (write-time aggregation / CQRS-lite) and it's the most interesting
decision in the codebase. Chapters 04, 05 and 10 unpack its correctness and
concurrency implications.

## 1.6 What layer is missing

A production version of this shape would normally also have:

- **A service layer** between controller and DB, so business rules are testable
  without HTTP. Right now `recalculateDailyScore` lives inside a controller file.
- **A repository/DAL layer** so SQL isn't sprinkled through controllers.
- **A validation layer** (zod/joi) at the edge of every handler.
- **A migration tool** instead of re-running `schema.sql` on boot.
- **An error-handling middleware** so every `catch` doesn't hand-roll a 500.

Chapter 03 shows exactly how to introduce those without a rewrite.

---
**Next:** [02 — Frontend Architecture](02-frontend.md)
