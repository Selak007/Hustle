# 13 — Add-Ons Roadmap

Twenty enhancements that take Hustle from "personal tracker" to something you'd
demo in an interview. Each has: what it is, **the system-design concept it
teaches**, a design sketch, and an effort estimate in focused working sessions
(1 session ≈ a few hours).

Ordered roughly by value-per-effort. **Do #0 first.**

---

## #0 — The foundation pass (prerequisite for everything)
**Effort: 1–2 sessions · Teaches: production hygiene**

Sessions 1–2 of the [audit work order](12-code-audit.md): rotate the credential,
structured logging, rate limiting, helmet, transactions, input validation, plus
the scoring unit tests from chapter 11. Everything below is easier and safer
afterwards. Resist the urge to build features on a foundation you can't debug.

---

## Tier 1 — High value, low effort

### #1 — Server-authoritative timezones
**Effort: 1 session · Teaches: trust boundaries, temporal modelling**

Add `users.timezone TEXT NOT NULL DEFAULT 'UTC'` (IANA), captured at signup via
`Intl.DateTimeFormat().resolvedOptions().timeZone` and editable in settings.
Delete every `todayDate` from every request body; derive it server-side with
`(now() AT TIME ZONE $tz)::date`. Fixes audit findings #7 and #14, and unlocks
#5 below (scheduled rollover) which is impossible without it.

### #2 — One round trip per action
**Effort: half a session · Teaches: API design, chattiness, latency budgets**

Return `{ task, dayLog, totalScore, currentStreak }` from every mutating
endpoint; delete the follow-up `GET /summary` and `GET /heatmap` calls, and patch
the single changed heatmap cell client-side. 3 round trips → 1. Measure before
and after in DevTools — seeing the waterfall shrink is the lesson.

### #3 — Honest heatmap visualisation
**Effort: half a session · Teaches: data-visualisation encoding**

Colour intensity encodes **score**; a small corner dot encodes **planned**; a
ring encodes **today**. Add year navigation (`◀ 2025 | 2026 ▶` — the data and
endpoint already support it; only `Heatmap.currentYear` is hardcoded). Add a
hover tooltip with the day's numbers, `prefers-reduced-motion` support, and ARIA
labels. Fixes findings #25, #30, #32.

### #4 — Task metadata: priority, tags, notes, edit, reorder
**Effort: 1 session · Teaches: schema evolution, migrations, many-to-many**

```sql
ALTER TABLE tasks ADD COLUMN priority SMALLINT NOT NULL DEFAULT 2,  -- 1 high … 3 low
                  ADD COLUMN notes TEXT,
                  ADD COLUMN position INTEGER;
CREATE TABLE tags (id serial PK, user_id int, name text, color text,
                   UNIQUE(user_id, name));
CREATE TABLE task_tags (task_id int, tag_id int, PRIMARY KEY (task_id, tag_id));
```
Score weighting by priority (high = ±8, low = ±3) makes the number meaningful.
Drag-to-reorder teaches **fractional indexing** (store positions as floats, or
LexoRank strings, so inserting between two items never rewrites the whole list).
Add the missing `PATCH /api/tasks/:id` to edit text — a genuine gap today.

### #5 — Server-side scheduled rollover
**Effort: 1 session (needs #1) · Teaches: cron, distributed locks, idempotency**

```
every 15 min:
  for each timezone that just passed 00:05 local:
    for each user in that timezone:
      BEGIN
        SELECT pg_advisory_xact_lock(hashtext('rollover:' || user_id));
        WITH moved AS (UPDATE tasks SET status='rolled' WHERE ... RETURNING ...)
        INSERT INTO tasks SELECT ... FROM moved;
        recompute affected daily_logs;
      COMMIT
```
Removes the client-triggered batch job, fixes findings #5/#6/#16 at once, and
makes "went on holiday for a week" behave sensibly. Start with `node-cron` +
advisory lock; graduate to `pg-boss` when you want retries and visibility.
This is the single biggest architectural upgrade available to the app.

### #6 — PWA: installable, offline-capable
**Effort: 1 session · Teaches: service workers, cache strategies, offline sync**

`manifest.json` + icons + a service worker with **cache-first** for the app shell
and **network-first** for API calls. Then the interesting part: queue mutations
made while offline in IndexedDB and replay them on `sync`. That forces you to
confront **conflict resolution** (last-write-wins? per-field merge? CRDTs?) —
one of the genuinely hard problems in distributed systems, in miniature.

### #7 — Insights dashboard
**Effort: 1 session · Teaches: analytical SQL, window functions**

Completion rate by weekday, best/worst hours (from `completed_at`), rolling
7/30-day averages, most-rolled tasks ("you've avoided 'call the dentist' for
12 days"), tag breakdowns. All doable in SQL with `GROUP BY`, `FILTER`,
`AVG() OVER (ORDER BY d ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`.
Chart it with a small library or hand-rolled SVG.

### #8 — Data export / import
**Effort: half a session · Teaches: streaming, content negotiation, GDPR**

`GET /api/export?format=json|csv` streaming with `res.write()` (not
`JSON.stringify` of everything — that's an OOM waiting to happen on big
datasets), plus an import endpoint with validation and dry-run. Ticks the "right
to data portability" box and doubles as your personal backup.

---

## Tier 2 — Meaningful features, moderate effort

### #9 — Real-time multi-device sync
**Effort: 1–2 sessions · Teaches: SSE/WebSockets, pub-sub, stateful scaling**

Start with **SSE** (`GET /api/events`, `EventSource`, auto-reconnect built in) —
server → client only, which is all you need. Broadcast `task.created`,
`task.completed`, `day.updated`. Then discover the real lesson: with two app
instances, an event on instance A never reaches a client connected to instance B.
You now need a **Redis pub/sub backplane**. That's the moment a simple monolith
stops being simple — worth experiencing first-hand.

### #10 — Recurring tasks
**Effort: 1–2 sessions · Teaches: temporal modelling, materialisation strategy**

```sql
CREATE TABLE task_templates (id, user_id, text, rrule TEXT, active BOOLEAN);
-- rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR'  (RFC 5545)
```
The design decision worth agonising over: **materialise ahead** (generate real
task rows for the next N days — simple queries, but edits to the template must
reconcile future instances) vs **generate on read** (always correct, but every
query must expand the rule, and you can't complete a task that doesn't exist).
Most calendars materialise ahead with an exceptions table. Doing this teaches you
why calendar software is hard.

### #11 — Notifications
**Effort: 1–2 sessions · Teaches: async jobs, third-party integration, retries**

Morning briefing e-mail, evening "you have 3 unfinished missions" push, streak-
at-risk warning. Web Push (VAPID) for browsers; Resend/SES for e-mail. The
system-design content is all in the delivery: a job queue, exponential backoff,
dead-letter handling, per-user quiet hours (needs #1's timezone), unsubscribe
tokens, and **idempotency so a retry doesn't send the same mail twice**.

### #12 — Accessibility & polish pass
**Effort: 1 session · Teaches: a11y, progressive enhancement**

Keyboard navigation everywhere, focus traps in the panel, ARIA roles/labels,
`prefers-reduced-motion`, `prefers-color-scheme` (the CSS custom properties make
theming nearly free), contrast audit, screen-reader test, `<noscript>` message.
Run Lighthouse and axe; fix what they find.

### #13 — Full-text search over tasks
**Effort: half a session · Teaches: inverted indexes, ranking**

```sql
ALTER TABLE tasks ADD COLUMN tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('english', text || ' ' || coalesce(notes,''))) STORED;
CREATE INDEX idx_tasks_tsv ON tasks USING GIN(tsv);
SELECT *, ts_rank(tsv, q) FROM tasks, plainto_tsquery('english',$1) q
 WHERE user_id=$2 AND tsv @@ q ORDER BY ts_rank DESC;
```
Teaches **GIN vs B-tree**, stemming, stop words, and ranking — the same concepts
Elasticsearch implements, without adding a service. Add trigram fuzzy matching
(`pg_trgm`) for typo tolerance.

### #14 — Event log / audit trail / undo
**Effort: 1 session · Teaches: event sourcing, CQRS, immutability**

```sql
CREATE TABLE task_events (id bigserial, user_id int, task_id int,
  type text, payload jsonb, created_at timestamptz DEFAULT now());
```
Append-only. Gives you undo (replay the inverse), "you rolled this 5 times"
analytics, forensics, and a rebuildable `daily_logs`. Chapter 10 §10.8 explains
why this is CQRS-lite and why you *shouldn't* go all the way to full event
sourcing here.

### #15 — Focus timer (Pomodoro) with time tracking
**Effort: 1 session · Teaches: client-side timers, interval data, aggregation**

```sql
CREATE TABLE focus_sessions (id, user_id, task_id, started_at timestamptz,
  ended_at timestamptz, kind text);   -- 'focus' | 'break'
```
"Estimated vs actual" per task is genuinely useful data about yourself. The
technical lesson: timers must survive tab close (persist `started_at`, compute
elapsed from the clock — never accumulate in a `setInterval` counter).

---

## Tier 3 — Ambitious / portfolio-grade

### #16 — Native-feeling mobile app
**Effort: 2–3 sessions · Teaches: offline-first, API versioning, token storage on device**

Either wrap the PWA (#6) or build React Native/Flutter against the same API. The
design work is API versioning (`/api/v1`) — because now you have clients you
can't force-update, which changes how you evolve every endpoint forever.

### #17 — Social accountability
**Effort: 2–3 sessions · Teaches: authorization models, privacy, N+1 at scale**

Friends, shared streaks, leaderboards, "accountability partners" who see your
completion rate but not your task text. This is where a **permission model**
becomes real (owner / friend / public per field), where **RLS** earns its keep,
and where the naive leaderboard query melts (`ORDER BY score DESC LIMIT 10`
across all users needs a cached ranking, e.g. a Redis sorted set).

### #18 — AI-assisted planning
**Effort: 2–3 sessions · Teaches: LLM integration, prompt/response contracts, cost control**

Suggest tomorrow's tasks from your history; break "learn system design" into
subtasks; a weekly written retrospective; natural-language capture
("gym mon wed fri at 7" → a recurring task). Real engineering content: **strict
JSON schema responses**, timeouts, streaming, per-user token budgets, caching
identical prompts, graceful degradation when the provider is down, and **never
sending more user data than the feature needs**.

### #19 — Full observability stack
**Effort: 1–2 sessions · Teaches: the three pillars, SLOs**

`prom-client` metrics → Prometheus → Grafana dashboards; OpenTelemetry traces;
structured logs shipped to Loki/Better Stack. Define an **SLO** ("99% of task
mutations complete in < 500 ms over 30 days"), compute the error budget, and
alert on burn rate rather than raw thresholds. This is the difference between
"I built an app" and "I operate a service".

### #20 — Multi-tenancy / teams
**Effort: 3+ sessions · Teaches: tenancy models, RLS, migration of an existing schema**

Add `organizations`, `memberships`, roles, shared boards. The core lesson is
choosing a tenancy model — shared-schema-with-`tenant_id` (what you'd do; add
RLS), schema-per-tenant, or database-per-tenant — and then **migrating a
single-tenant schema into it without downtime**, which is the expand/migrate/
contract dance from chapter 09 §9.3 at full difficulty.

---

## Suggested learning path

If your goal is to *learn system design* rather than to ship features, do them in
this order — each one forces a concept you can't fake:

```
#0  foundation ....... you cannot learn from a system you can't observe
#1  timezones ........ trust boundaries + temporal correctness
#2  round trips ...... latency budgets, API chattiness
#5  scheduled jobs ... cron, distributed locks, idempotency
#6  PWA offline ...... caching strategies, conflict resolution
#9  real-time ........ pub/sub, stateful scaling, the backplane problem
#14 event log ........ immutability, projections, CQRS
#19 observability .... SLOs, the three pillars
#17 social ........... authorization models, ranking at scale
```

That sequence walks you from "a CRUD app" to "a distributed system" one honest
step at a time — and every step is justified by a problem you actually hit,
which is the only way this knowledge sticks.

---
**Prev:** [12 — Code Audit](12-code-audit.md) · **Next:** [14 — Glossary & Drills](14-glossary-and-drills.md)
