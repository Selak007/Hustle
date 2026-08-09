# 12 — Code Audit: What's Actually Wrong

Every finding below is a real issue in the current `main`, with the file, why it
matters, and the fix. Severity: 🔴 critical · 🟠 high · 🟡 medium · 🟢 low.

Ordered by severity, then by effort. Use this as a work queue.

---

## 🔴 Critical

### #1 — Production database credentials committed to the repository
**`fix_scores.js:9`** — a full Neon connection string with username and password,
present in git history and in every clone.

> Impact: total database compromise (read, modify, drop). Automated scanners find
> these within minutes of a push.

**Fix:** rotate the Neon password immediately; read from `process.env.DATABASE_URL`;
enable GitHub secret scanning + push protection; add `gitleaks` to CI and
pre-commit. Rotation is mandatory — deleting the file does not un-publish it.
*(This PR removes the hardcoded value; only you can rotate the credential.)*
See chapter 07 §7.1.

### #2 — Errors are silently discarded everywhere
**All controllers**, 11 occurrences of:
```js
} catch (error) { res.status(500).json({ success:false, error:'Server error ...' }); }
```
The `error` object is never logged. When production breaks — and it has, five
times — there is **no diagnostic information at all**.

**Fix:** structured logging (`pino`) + a central error-handling middleware +
error tracking (Sentry). Chapter 03 §3.3.

### #3 — TLS certificate verification disabled on the database connection
**`config/db.js:10`** and **`fix_scores.js:10`** — `ssl: { rejectUnauthorized: false }`.
Traffic is encrypted but the server is **not authenticated**; a MITM can read and
modify every query, including credentials.

**Fix:** `sslmode=verify-full` in the URL, or `rejectUnauthorized: true` with
Neon's CA. Chapter 07 §7.3.

---

## 🟠 High

### #4 — No rate limiting on authentication (or anywhere)
**`server.js`** — unlimited login attempts. Each costs ~100 ms of single-threaded
bcrypt CPU, so this is both credential stuffing *and* an easy DoS.
**Fix:** `express-rate-limit` (5/15 min on login, 3/h on signup, 120/min global) +
`app.set('trust proxy', 1)`. Chapter 07 §9.

### #5 — Rollover is not atomic; a crash mid-loop destroys tasks
**`taskController.js:159-170`** — `UPDATE old SET completed=true` then
`INSERT new` as two separate statements with no transaction. A failure between
them marks the task done and never recreates it: **silent data loss**.
**Fix:** wrap in `BEGIN/COMMIT` on a single pooled client. Chapter 03 §3.5.

### #6 — Concurrent rollover duplicates every task
Two tabs (or a double-click) both `SELECT` the same stale rows before either
`UPDATE`s → each inserts a copy. Reproducible in ten seconds.
**Fix:** `SELECT pg_advisory_xact_lock(userId)` at the start of the transaction,
or a single set-based `WITH ... UPDATE ... INSERT` statement.

### #7 — `todayDate` is client-supplied and drives business logic
**`taskController.js:16`, `statsController.js:110`** —
`const todayStr = req.body.todayDate || ...` then `isPast = dateStr < todayStr`.
A client can send any date and never be penalised, or sweep future tasks into
today.
**Fix:** store `users.timezone` (IANA) and derive "today" server-side.
Chapter 05 §5.4.

### #8 — No input validation: client errors surface as 500s
`?date=banana` → Postgres `22007` → 500. `text` over 500 chars → `22001` → 500.
Missing/invalid `year` → 500. Malformed JSON → Express's default HTML error page.
**Fix:** validate at every handler boundary (zod), return 400 with a field-level
message.

### #9 — No transaction/lock around the score read-modify-write
**`recalculateDailyScore`** does SELECT → compute in JS → UPSERT. Concurrent
requests **lose updates** (chapter 03 §3.6).
**Fix:** compute the aggregate inside the `INSERT ... SELECT ... ON CONFLICT`
statement so it's atomic.

### #10 — `package.json` and `package-lock.json` disagree; the app depends on it
`server/package.json` declares `express ^4.19.2`, `bcryptjs ^2.4.3`,
`dotenv ^16.4.5`; `server/package-lock.json` contains **express 5.2.1**,
bcryptjs 3.0.3, dotenv 17.4.2. Two consequences:
- `npm ci` **fails** (lockfile out of sync), so builds can't be reproducible.
- The SPA catch-all `app.get('/{*splat}')` is **Express 5 syntax**. Verified: on
  Express 4.19.2 that route matches *nothing* — every deep link and refresh on a
  non-file path returns 404. The app only works because `npm install` currently
  resolves `^4.19.2`… to whatever the lockfile pins. This is a latent production
  outage.

**Fix:** decide on Express 5, set `"express": "5.x"` in `package.json`,
regenerate the lockfile, and switch the build to `npm ci`.

---

## 🟡 Medium

### #11 — No security headers
No `helmet`, no CSP, no HSTS, no `X-Frame-Options`; `X-Powered-By: Express` is
advertised. Chapter 07 §7.6.

### #12 — CORS allows every origin
`app.use(cors())` → `Access-Control-Allow-Origin: *`. Not exploitable today
(Bearer auth, same-origin frontend) but wrong by default and a real hole the day
you move to cookies. Chapter 07 §7.6.

### #13 — JWTs cannot be revoked; 24 h lifetime; stored in `localStorage`
Logout is client-side only. Password change doesn't invalidate anything. An XSS
yields a full-day account takeover.
**Fix:** short access token + rotating refresh token in an HttpOnly cookie +
`token_version`. Chapter 06 §6.3.

### #14 — Streak uses server UTC while everything else uses client-local dates
**`statsController.js:72-87`.** For UTC+5:30 users the streak is one day behind
between 00:00 and 05:30 local, every day.
**Fix:** same as #7.

### #15 — Non-sargable heatmap query
**`statsController.js:14`** — `EXTRACT(YEAR FROM log_date) = $2` prevents the
index from being used as a range.
**Fix:** `log_date >= make_date($2,1,1) AND log_date < make_date($2+1,1,1)`.

### #16 — N+1 queries in rollover
2 queries per stale task + 1 per affected date. 20 tasks ≈ 41 round trips to
Singapore ≈ 1.6 s, on **every page load**. Chapter 03 §3.5.

### #17 — Three HTTP round trips per checkbox click
`PATCH complete` → then `GET /stats/summary` → then `GET /stats/heatmap` (a full
year of rows).
**Fix:** return `{task, dayLog, totalScore, streak}` from the mutation. Highest
performance-per-line-of-code change in the app. Chapter 10 §10.4.

### #18 — `schema.sql` executed on every boot
No migration versioning, can't express a column addition, and two instances
booting concurrently race on DDL → crash loop. Chapter 09 §9.3.

### #19 — No graceful shutdown
No `SIGTERM` handler: deploys kill in-flight requests and leak pooled
connections. No `unhandledRejection` handler either. Chapter 03 §3.8.

### #20 — No environment validation at startup
A missing `JWT_SECRET` doesn't fail the boot — it fails at the first user's
login. **Fix:** validate required vars (and `JWT_SECRET.length >= 32`) before
`listen()`.

### #21 — Unknown `/api/*` paths return the HTML shell with 200
The SPA catch-all swallows API typos.
**Fix:** a 404 JSON handler mounted on `/api` before the catch-all.

### #22 — "Rolled over" is encoded as `completed=true AND completed_at IS NULL`
A third state smuggled through two booleans; the existing `rolled_over` column
isn't used by the scorer; `fix_scores.js` re-implements the rule and has already
drifted from it.
**Fix:** an explicit `status` enum. Chapter 05 §5.1.

### #23 — `PATCH /:id/complete` toggles instead of setting
Not idempotent: a retried request undoes the completion.
**Fix:** `PUT /:id { completed: true }`.

### #24 — Missing database constraints
`tasks.user_id` is **nullable** (orphan rows are legal); nothing enforces
`completed_at IS NULL OR completed`; nothing rejects blank task text.
**Fix:** the `ALTER TABLE`s in chapter 04 §4.4.

### #25 — Heatmap colour requires `next_day_planned`
**`heatmap.js:702`** — a day with +30 score but no "LOCK IN BRIEFING" renders as
completely inactive. Score and planning are orthogonal facts fighting over one
visual channel. Product bug, not a code bug.

### #26 — `fix_scores.js` duplicates business logic and has drifted
It re-implements scoring (ignoring `rolled_over`), requires `server/node_modules`
via a relative path, hardcodes credentials (#1), has no dry-run, and logs nothing
persistent.
**Fix:** import the shared `computeDayScore`, read env config, add `--dry-run`.

### #27 — `bcryptjs` blocks the event loop; cost factor 10 is dated
Pure-JS bcrypt runs on the main thread; ~100 ms per hash freezes the whole
server. Cost 10 is ~2015-appropriate; 12 is today's floor.
**Fix:** native `bcrypt` or `argon2id`, cost tuned to ~250 ms.

---

## 🟢 Low / polish

### #28 — `SELECT *` where a projection would do
`authController.js:17` pulls the password hash just to check existence;
`taskController` selects every column to read two. Use explicit column lists.

### #29 — `.replace('Bearer ', '')` replaces the first match anywhere
**`middleware/auth.js:10`.** Use `authHeader.slice(7)`. Also pass
`{ algorithms: ['HS256'] }` to `jwt.verify` — never let a token pick its own
verification algorithm.

### #30 — Dead code and dead UI
- The "MAINTAIN LINK" remember-me checkbox is never read by any JS.
- `bestStreak` is computed server-side and never displayed.
- `Heatmap.currentYear` is fixed to the current year; no way to view past years.
- `statsController.js` has a stray double blank line where a function was removed.

### #31 — 365 individual click listeners on the heatmap, rebuilt on every refresh
Use event delegation on the container. Chapter 02 §2.6.

### #32 — Accessibility gaps
No `prefers-reduced-motion` guard on 371 staggered cell animations; no ARIA on
the heatmap; no visible focus styles; the checkbox custom styling may not be
keyboard-operable; colour is the only channel conveying score.

### #33 — Third-party font CDN
`fonts.googleapis.com` is render-blocking on first paint and sends every
visitor's IP to Google. Self-host two `woff2` files instead.

### #34 — No README, no `.env.example`, no LICENSE
Nobody (including future you) can set this project up from a clean clone.
*(This PR adds the first two.)*

### #35 — `express.json()` has no size limit and `trust proxy` is unset
100 kB default bodies for a to-do payload; and behind Render's proxy `req.ip` is
the proxy's address, which will silently defeat per-IP rate limiting.

---

## Suggested work order

```
Session 1 (security)     #1 rotate · #2 logging · #3 TLS · #4 rate limit · #11 helmet · #20 env validation
Session 2 (correctness)  #5 transaction · #6 lock · #9 atomic score · #8 validation · #24 constraints
Session 3 (dates)        #7 + #14 users.timezone, server-authoritative "today"  (+ tests from ch. 11)
Session 4 (perf)         #17 one round trip · #15 sargable · #16 set-based rollover · #31 delegation
Session 5 (foundations)  #10 deps/lockfile · #18 migrations · #19 shutdown · #34 docs · CI from ch. 11
Session 6 (modelling)    #22 status enum · #23 PUT · #25 heatmap colours · #26 repair script
```

Each session is a few focused hours. Do them in order — later work is much easier
once #2 (logging) and the chapter 11 test suite exist.

---
**Prev:** [11 — Testing & CI/CD](11-testing-cicd.md) · **Next:** [13 — Add-Ons Roadmap](13-addons-roadmap.md)
