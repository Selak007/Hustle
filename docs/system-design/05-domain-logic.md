# 05 — Domain Logic Deep Dive

This chapter is about the part of Hustle that no tutorial teaches: **the rules
that make it *this* app**. Five of the seven commits in the repo's history are
timezone/scoring fixes, which tells you where the difficulty actually lives.

## 5.1 The scoring rule

`server/controllers/taskController.js → recalculateDailyScore()`

```
for each task on day D:
    completed && completed_at != NULL   → +1 completed      (+5 points)
    completed && completed_at == NULL   → rolled over       (0 points, no penalty)
    !completed && D < today             → missed            (−5 points)
    !completed && D >= today            → still open        (0 points)

score(D) = 5 * (completed − missed)
```

### The sentinel-value smell

Look at how "rolled over" is encoded: `completed = true` **and**
`completed_at IS NULL`. Two booleans overloaded to represent a third state. The
`rollover` handler creates this deliberately:

```js
await db.query('UPDATE tasks SET completed = true WHERE id = $1', [task.id]);
// completed_at intentionally left NULL to mean "not really done, just moved"
```

This works, but it means **the meaning of `completed` depends on another
column** — a rule that lives only in the developer's head and in comments. Every
future query must remember it. Proof that this is dangerous: `fix_scores.js`
re-implements the rule and the schema's `rolled_over` column (which exists!) is
never consulted by the scorer.

The correct modelling is an explicit state machine:

```sql
CREATE TYPE task_status AS ENUM ('open','done','rolled','cancelled');
ALTER TABLE tasks ADD COLUMN status task_status NOT NULL DEFAULT 'open';
```

```
        ┌──────────────── complete ───────────────┐
        ▼                                         │
     ┌──────┐   uncomplete   ┌──────┐             │
     │ open │◄───────────────│ done │─────────────┘
     └──┬───┘                └──────┘
        │ midnight passes with status='open'
        ▼
    ┌────────┐  creates a NEW 'open' task for today
    │ rolled │  (terminal for this row)
    └────────┘
```

Benefits: one column to read, `CHECK` constraints become expressible, adding
"cancelled" or "snoozed" later is one enum value instead of a third boolean, and
the scorer becomes `COUNT(*) FILTER (WHERE status='done')`. **Explicit states
beat boolean combinations** — a rule worth carrying into every project you write.

### Is the scoring rule itself good?

Two product-level observations:

- **Symmetric ±5** means a day with 3 done and 3 missed scores 0 — visually
  identical to a day where you did nothing. Consider score = completed·5 −
  missed·2, or a completion *ratio*, so effort is never invisible.
- **Rolling over is free.** You can roll the same task for 40 days at zero cost.
  A "decay" rule (each rollover of the same `original_date` costs 1 point, or the
  task auto-cancels after N rollovers) restores the incentive. That's add-on #4.

## 5.2 The rollover workflow

Triggered by `Tasks.bootSequence()` on *every* page load and at the midnight
timer — i.e. **the client drives a batch job**.

```
CLIENT                          SERVER
bootSequence()
  todayDate = local YYYY-MM-DD
  POST /api/tasks/rollover ───►  SELECT tasks WHERE completed=false
       {todayDate}                      AND target_date < todayDate
                                 for each:
                                   UPDATE old  SET completed=true
                                   INSERT new  (target_date=today,
                                                rolled_over=true,
                                                original_date=COALESCE(orig,old))
                                 recalc score for each affected old day
                                 ensure today's log exists, recalc today
  ◄─── new tasks[]
  loadTasks(today), loadTasks(tomorrow), updateScore()
```

`original_date` is preserved through the chain (`task.original_date || task.target_date`),
so a task rolled five times still remembers when you first meant to do it. That's
a genuinely thoughtful bit of modelling — it makes "you've been avoiding this for
5 days" possible (add-on #4).

### Four things wrong with client-driven rollover

1. **It never runs if you never open the app.** Go on holiday for a week and
   nothing rolls until you return — then everything rolls at once, all landing on
   the day you came back.
2. **It's not concurrency-safe.** Two tabs (or a double-click) both `SELECT` the
   same stale rows before either `UPDATE`s → **the task is duplicated**. There is
   no lock, no transaction, no unique constraint stopping it. Easy to reproduce.
3. **The client decides what "today" is.** See §5.4 — this is also a data
   integrity hole.
4. **N+1 queries with no transaction** — see chapter 03 §3.5. A crash mid-loop
   loses a task permanently.

### The server-side alternative

```
Every hour, for each timezone that just crossed 00:05 local:
    SELECT users WHERE timezone IN (those zones)
    for each user: run rollover in ONE transaction, set-based
```

This needs (a) a `users.timezone` column, (b) a scheduler (`node-cron` in-process,
or an external cron hitting a protected endpoint, or a proper queue), and
(c) idempotency so a retry doesn't double-roll. That's add-on #5 and it's the
single biggest architectural upgrade available to this app — it converts a
client-triggered side effect into a **scheduled, observable, retryable job**.

Note the trade-off honestly: in-process `node-cron` breaks the moment you run two
instances (both fire). At that point you need a distributed lock
(`pg_advisory_lock`) or a real queue (BullMQ/Redis, pg-boss). This is precisely
the path every startup walks.

## 5.3 Streak calculation

`statsController.getSummary()` loads **every** `daily_logs` row for the user,
builds a map, and scans.

```js
// best streak: longest run of consecutive dates where next_day_planned = true
// current streak: walk backwards from today (or yesterday if today unlogged)
```

Three observations:

**(a) The definition is surprising.** The streak counts days you pressed "LOCK IN
BRIEFING" — *planning*, not *doing*. A day where you completed every task but
didn't plan tomorrow breaks the streak. That may be intentional (the app's thesis
is "always plan tomorrow"), but it must be explained in the UI, because users
will read "STREAK 🔥" as "days active".

**(b) It uses server UTC while everything else uses client-local dates.**

```js
const now = new Date();
let checkDateStr = `${now.getUTCFullYear()}-...`;   // ← UTC
```

For a user in UTC+5:30, between 00:00 and 05:30 IST the server still thinks it's
yesterday. The streak silently reads one day behind for 5.5 hours a day. The code
even admits it in a comment. Fix: accept the client date (as every other endpoint
does) or, better, store `users.timezone` and compute server-side (§5.4).

**(c) It's O(all history) in application memory.** Fine at 365 rows/year; wasteful
forever. Postgres does gap-and-islands natively:

```sql
WITH d AS (
  SELECT log_date,
         log_date - (ROW_NUMBER() OVER (ORDER BY log_date))::int * INTERVAL '1 day' AS grp
    FROM daily_logs WHERE user_id = $1 AND next_day_planned
)
SELECT COUNT(*) AS streak_len, MIN(log_date), MAX(log_date)
  FROM d GROUP BY grp ORDER BY streak_len DESC LIMIT 1;
```

The trick — subtract the row number from the date so consecutive dates collapse
to the same constant — is *the* classic SQL interview puzzle. Learn it once.

Also: `bestStreak` is computed but never displayed anywhere in the UI. Dead data.

## 5.4 The timezone problem (read this twice)

This is the hardest correctness problem in the app and the reason for commits
`53f2544`, `a0fcf20`, `af2c44f`, and `1d338a6`.

### Why it's hard

"Today" is not a property of the universe. It's a property of **an observer's
location**. Your server is in UTC. Neon is in Singapore. You are in IST. At
2026-08-09 23:00 IST it is *already* 2026-08-09 17:30 UTC — same day. But at
2026-08-09 02:00 IST it is still **2026-08-08** 20:30 UTC — different day. Any
code that says `new Date().toISOString().split('T')[0]` on the server is asserting
"the user lives in UTC".

### The three layers Hustle passes through

```
1. JS Date        → an instant (ms since epoch). NO timezone stored.
                    Its getFullYear() uses the machine's local zone;
                    getUTCFullYear() uses UTC. Mixing them is the bug.
2. Wire (JSON)    → 'YYYY-MM-DD' strings. Zone-free by construction. ✅
3. Postgres DATE  → calendar day, no zone. Compared lexicographically. ✅
```

The fix the repo converged on is sound in principle:

```js
// public/js/tasks.js — compute the day in the USER's local zone
toLocalDateStr(date) {
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
}
// then send it with every mutating request
POST /api/tasks { text, targetDate, todayDate }
```

Plus the `pg` DATE parser override so the value never round-trips through a
`Date` object again. Together these eliminate the ±1-day shift.

### But it introduces a *security* problem

The client is now the authority on what day it is, and the server trusts it:

```js
const todayStr = req.body.todayDate || new Date().toISOString().split('T')[0];
const isPast = dateStr < todayStr;      // ← attacker-controlled comparison
```

Send `{"todayDate":"1999-01-01"}` and no day is ever "past", so **you are never
penalised for missed tasks**. Send `{"todayDate":"2030-01-01"}` and rollover will
sweep every future task into today. The score is client-controlled. For a personal
tracker that's "only cheating yourself" — but the *pattern* (trusting client input
for a server-side authorization/business decision) is exactly how real
vulnerabilities are born.

### The correct design

Store the user's timezone once; derive everything server-side.

```sql
ALTER TABLE users ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';  -- IANA, e.g. 'Asia/Kolkata'
```

```js
// client, once at signup/login:
Intl.DateTimeFormat().resolvedOptions().timeZone   // → 'Asia/Kolkata'

// server, everywhere:
const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: user.timezone })
                   .format(new Date());            // en-CA renders as YYYY-MM-DD
// or in SQL:
SELECT (now() AT TIME ZONE $1)::date;
```

Now: the server is authoritative, the client can't cheat, scheduled server-side
rollover becomes possible, and a user who travels keeps a coherent history.
Validate the incoming zone against `Intl.supportedValuesOf('timeZone')`.

**Store IANA names (`Asia/Kolkata`), never fixed offsets (`+05:30`)** — offsets
change with DST and with government decisions; the IANA database tracks that.

### Timezone facts that will bite you eventually

- Offsets are not always whole hours: `+05:30` (India), `+05:45` (Nepal),
  `+08:45` (Eucla).
- DST means some local days have 23 or 25 hours, and some wall-clock times occur
  twice or never.
- `Date.parse('2026-08-09')` is **UTC**; `Date.parse('2026-08-09T00:00:00')` is
  **local**. That one-character difference is a real bug generator — and it's why
  `heatmap.js` correctly writes `new Date(dateStr + 'T00:00:00')` when formatting
  for display.
- Never do date arithmetic by adding `86400000` ms — across a DST boundary that's
  wrong. Use `setDate(getDate() + 1)` (which the code does correctly) or a library
  (`date-fns-tz`, Temporal API).

## 5.5 The midnight crossover problem

A user leaves the tab open overnight. At 23:59 `Tasks.todayDate = '2026-08-09'`.
At 00:01 the app is still writing tasks to the 9th.

`App.setupMidnightTimer()` handles it: compute ms until `setHours(24,0,0,0)`,
then re-run `bootSequence()` and re-arm. Good instinct, two weaknesses:

1. **Sleep/suspend.** A closed laptop doesn't fire timers on schedule; on wake,
   the timer may fire hours late (or immediately, depending on the platform).
2. **No verification.** Nothing re-checks that the recomputed date actually
   changed.

Belt-and-braces version:

```js
const check = () => {
  const t = Tasks.toLocalDateStr(new Date());
  if (t !== Tasks.todayDate) { Tasks.bootSequence(); Heatmap.refresh(); }
};
document.addEventListener('visibilitychange', () => !document.hidden && check());
window.addEventListener('online', check);
setInterval(check, 60_000);        // cheap safety net; no timer-drift math needed
```

Polling once a minute is unglamorous and completely reliable. Prefer boring
correctness over clever scheduling.

## 5.6 The invariants (write these as tests)

An **invariant** is a statement that must be true at all times. Listing them is
how you turn vague "the scores are wrong" into a test suite:

1. For every `(user, date)`, `daily_logs.score = 5 × (tasks_completed − tasks_missed)`.
2. `tasks_completed(user,D)` = count of tasks with `target_date=D`, `completed`,
   `completed_at IS NOT NULL`.
3. `tasks_missed(user,D)` = 0 for all `D >= today(user)`.
4. A task with `rolled_over = true` always has a non-null `original_date` and
   `original_date <= target_date`.
5. Rolling over is **conservative**: for each stale open task, exactly one new
   task exists for today with the same text. No duplicates, no losses.
6. `completed_at IS NOT NULL ⇒ completed = true`.
7. Every task's `user_id` matches the JWT subject of the request that created it.

Invariants 1–3 are exactly what `fix_scores.js` repairs; invariant 5 is the one
the concurrency bug violates; invariant 6 should be a `CHECK` constraint.

## 5.7 What the domain model is missing

| Missing concept | Why you'd want it |
|---|---|
| Task priority / effort | not all missions are ±5 |
| Categories or tags | "how much did I do on fitness this month?" |
| Recurring tasks | "gym every Mon/Wed/Fri" — needs an RRULE and a materialiser |
| Ordering | no `position` column, so tasks can't be reordered (`created_at ASC` only) |
| Edit | you can create/complete/delete but never **edit** a task's text |
| Notes / subtasks | tree structures need `parent_id` or `ltree` |
| Explicit user timezone | §5.4 |
| Audit trail | an append-only `task_events` table gives you undo, analytics, and event sourcing |

That last one is worth a paragraph. Today `tasks` stores only current state, so
"how many times did I roll this?" is unanswerable. An **event-sourced** design
stores facts (`TaskCreated`, `TaskCompleted`, `TaskRolled`) and derives state.
`daily_logs` is then just a projection — and the fact that Hustle already
maintains a derived aggregate table means it's *halfway to CQRS without knowing
it*. Chapter 10 §10.8 continues.

---
**Prev:** [04 — Data Layer](04-data-layer.md) · **Next:** [06 — Auth](06-auth.md)
