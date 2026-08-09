# 11 — Testing, CI/CD & Code Quality

Current state: **zero tests, zero CI, zero linting.** Verification is "open the
browser and click". Given that five of seven commits are bug fixes for
date/scoring logic, this is not a coincidence — that logic is exactly what unit
tests are best at.

## 11.1 The test pyramid

```
        ╱ E2E ╲          few, slow, brittle, highest confidence  (Playwright)
      ╱─────────╲
    ╱ integration ╲      HTTP + real DB, medium speed            (supertest + pg)
  ╱─────────────────╲
 ╱     unit tests     ╲  many, milliseconds, pure functions      (node:test / vitest)
```

Aim for something like 70/20/10. The anti-pattern is the "ice cream cone" — lots
of manual/E2E, no unit tests — which is where this repo is now.

## 11.2 Make the logic testable first

You cannot unit-test `recalculateDailyScore` today: it opens a DB connection.
Extract the rule into a pure function (chapter 03 §3.4), then:

```js
// tests/scoring.test.js — node:test, zero dependencies
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDayScore } from '../server/services/scoring.js';

const done    = { completed: true,  completed_at: new Date() };
const rolled  = { completed: true,  completed_at: null };
const open    = { completed: false, completed_at: null };

test('completed tasks are +5 each', () => {
  assert.deepEqual(computeDayScore([done, done], '2026-08-09', '2026-08-09'),
                   { score: 10, completed: 2, missed: 0 });
});

test('rolled-over tasks are never penalised', () => {
  assert.equal(computeDayScore([rolled, rolled], '2026-08-01', '2026-08-09').score, 0);
});

test('open tasks on a PAST day are -5 each', () => {
  assert.equal(computeDayScore([open, open], '2026-08-01', '2026-08-09').score, -10);
});

test('open tasks on TODAY are not yet missed', () => {
  assert.equal(computeDayScore([open, open], '2026-08-09', '2026-08-09').score, 0);
});

test('open tasks on a FUTURE day are not missed', () => {
  assert.equal(computeDayScore([open], '2026-08-20', '2026-08-09').score, 0);
});
```

Five tests, ~30 lines, and they encode every rule that took five commits to get
right. If they had existed, `fix_scores.js` probably wouldn't.

**Then test the dates**, because that's where the bugs actually were:

```js
test('day boundary in UTC+5:30 does not shift the date', () => {
  process.env.TZ = 'Asia/Kolkata';
  const localMidnightish = new Date('2026-08-09T00:30:00+05:30'); // = 19:00 UTC on the 8th
  assert.equal(toLocalDateStr(localMidnightish), '2026-08-09');   // NOT '2026-08-08'
});
```

Run the whole suite under several `TZ` values (`UTC`, `Asia/Kolkata`,
`America/New_York`, `Pacific/Chatham` for the +12:45 edge case) — that one CI
matrix would have caught every timezone commit in this repo's history.

## 11.3 Integration tests

Spin a real Postgres (Docker or Testcontainers), run migrations, exercise the HTTP
layer with `supertest`:

```js
const res = await request(app)
  .post('/api/tasks')
  .set('Authorization', `Bearer ${token}`)
  .send({ text: 'ship it', targetDate: '2026-08-09', todayDate: '2026-08-09' });
assert.equal(res.status, 201);
```

**Use a real database, not a mock.** Mocking `pg` tests your mock, not your SQL —
and the interesting bugs here (the DATE type parser, `ON CONFLICT`, the
`EXTRACT(YEAR)` predicate) are all in the SQL. Isolate tests by wrapping each in
a transaction that rolls back, or by truncating between tests.

The integration tests that matter most, drawn from the invariants in chapter 05 §5.6:

1. Signup → login → `/me` returns the right user.
2. A JWT for user A **cannot** read/complete/delete user B's task (the IDOR test).
3. Complete → `daily_logs.score` becomes 5; un-complete → back to 0.
4. Rollover moves an unfinished task from yesterday to today, exactly once,
   preserving `original_date`.
5. **Rollover called twice concurrently produces no duplicates** — the known bug.
   Write it as a failing test, then fix the code.
6. `?date=banana` returns 400, not 500.
7. Expired token → 401.

Test #5 is the valuable kind: a test that currently fails and documents a real
defect.

## 11.4 End-to-end

Playwright, one happy path plus one regression:

```js
test('user can sign up, add a task, complete it, and see the score', async ({ page }) => {
  await page.goto('/');
  await page.click('#show-signup');
  await page.fill('#signup-username', `u${Date.now()}`);
  ...
  await expect(page.locator('#score-value')).toHaveText('5');
});
```

Keep E2E few — they're slow and flaky (network, animations, timing). The
heuristic: E2E covers *journeys*, integration covers *contracts*, unit covers
*rules*.

Special note for this app: E2E is the only layer that can test the **midnight
crossover** and the **heatmap rendering**. Playwright's
`page.clock.setFixedTime()` lets you fast-forward past midnight deterministically —
that's how you test `setupMidnightTimer` without waiting 24 hours.

## 11.5 Test data and determinism

- **Fixtures/factories** — `makeUser()`, `makeTask({ target_date })` with sensible
  defaults, so a test only states what it cares about.
- **Never depend on the real clock.** Inject `now` as a parameter (which
  `computeDayScore` already does via `todayStr` — accidentally good design) or
  freeze it. Any test that behaves differently at 23:59 is a future 3 a.m. page.
- **No shared mutable state between tests**, so they can run in any order and in
  parallel.
- **Property-based testing** (`fast-check`) suits the scorer beautifully:
  *for any list of tasks, score always equals 5×(done − missed)*, generated over
  thousands of random inputs.

## 11.6 CI pipeline

`.github/workflows/ci.yml`:

```yaml
name: CI
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env: { POSTGRES_PASSWORD: postgres }
        options: >-
          --health-cmd pg_isready --health-interval 10s --health-retries 5
        ports: ['5432:5432']
    strategy:
      matrix:
        tz: [UTC, Asia/Kolkata, America/New_York]   # ← catches the timezone bugs
    env:
      TZ: ${{ matrix.tz }}
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/postgres
      JWT_SECRET: test-secret-at-least-32-characters-long
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm }
      - run: npm ci --prefix server
      - run: npx eslint .
      - run: npm audit --audit-level=high --prefix server
      - run: npx gitleaks detect --no-git -v      # would have caught the leaked DB password
      - run: node --test
```

The pipeline stages, conceptually:

```
lint → typecheck → unit → build → integration → security scan → deploy staging
     → smoke test → deploy prod (manual gate) → post-deploy health check
```

**Fail fast**: cheapest checks first. Lint failing in 5 s is better than
discovering it after a 6-minute test run.

## 11.7 Static analysis and code quality

| Tool | What it catches |
|---|---|
| **ESLint** | unused vars, `==` vs `===`, floating promises, unreachable code |
| **Prettier** | formatting arguments, permanently |
| **TypeScript** (or JSDoc + `checkJs`) | the entire class of "undefined is not a function" |
| **gitleaks / trufflehog** | committed secrets — see chapter 07 §7.1 |
| **npm audit / Dependabot** | vulnerable dependencies |
| **madge** | circular dependencies |

Migrating to TypeScript incrementally is realistic here: add `// @ts-check` and
JSDoc types to `services/scoring.js` first, get value immediately, no build step.
Types would have caught the `task.target_date` string-vs-Date confusion that
caused commit `1d338a6` — statically, at edit time.

Also add **pre-commit hooks** (husky + lint-staged) so lint/format/secret-scan run
before a commit exists. Cheapest possible feedback loop.

## 11.8 A pragmatic starting point

You don't need all of this. In one focused session you can have:

```
1. Extract computeDayScore() as a pure function          (30 min)
2. Write the 5 scoring tests + 4 timezone tests          (45 min)
3. Add eslint + prettier with default configs            (20 min)
4. Add the CI workflow above (lint + unit + gitleaks)    (30 min)
5. Add the IDOR integration test                         (30 min)
```

That's ~2.5 hours for a permanent safety net around the exact logic that has
already broken five times.

---
**Prev:** [10 — Scaling](10-scaling.md) · **Next:** [12 — Code Audit](12-code-audit.md)
