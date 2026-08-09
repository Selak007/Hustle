# Hustle — System Design, A to Z

A complete walkthrough of every engineering concept that lives inside this repository,
taught **from the actual code in `Hustle`**, from fundamentals to advanced.

Read the chapters in order. Each one follows the same shape:

1. **The concept** — the general theory, explained from zero.
2. **In this codebase** — the exact file/line where it shows up.
3. **What's wrong / what's missing** — how a senior engineer would critique it.
4. **Level-up** — how the same concept looks at 10x, 1000x, and 1M-user scale.

| # | Chapter | What you learn |
|---|---------|----------------|
| 01 | [Architecture Overview](01-architecture-overview.md) | Tiers, the full request lifecycle, why the code is laid out this way |
| 02 | [Frontend Architecture](02-frontend.md) | SPA, DOM, event loop, module pattern, rendering, client state |
| 03 | [Backend Architecture](03-backend.md) | Node.js runtime, Express middleware chain, MVC layering, routing |
| 04 | [Data Layer](04-data-layer.md) | Relational modelling, normalization, indexes, pooling, ACID, upserts |
| 05 | [Domain Logic Deep Dive](05-domain-logic.md) | Scoring, rollover, streaks, and the timezone problem that caused 5 commits |
| 06 | [Authentication & Authorization](06-auth.md) | bcrypt, JWT internals, stateless sessions, token storage, IDOR |
| 07 | [Security A–Z](07-security.md) | OWASP Top 10 mapped line-by-line onto this app, with fixes |
| 08 | [Networking A–Z](08-networking.md) | DNS → TCP → TLS → HTTP → CORS → caching → CDN → WebSockets |
| 09 | [Deployment & Operations](09-deployment-ops.md) | 12-factor, Render, migrations, health checks, logging, backups |
| 10 | [Scaling & Advanced System Design](10-scaling.md) | Statelessness, caching, replicas, sharding, queues, CAP, idempotency |
| 11 | [Testing, CI/CD & Code Quality](11-testing-cicd.md) | Test pyramid, fixtures, pipelines, static analysis |
| 12 | [Code Audit — What's Actually Broken](12-code-audit.md) | 30 concrete findings in this repo, ranked by severity |
| 13 | [Add-Ons Roadmap](13-addons-roadmap.md) | 20 enhancements, each with a design sketch and difficulty rating |
| 14 | [Glossary & Interview Drills](14-glossary-and-drills.md) | Every term defined + questions to test yourself |

## The 60-second summary of what Hustle is

A **single-user-per-account daily task tracker** with a GitHub-style contribution
heatmap. You add today's tasks, tick them off (+5 points each), plan tomorrow's
("lock in briefing"), and unfinished tasks auto-roll to today when you next open
the app. Missed days cost you points. A yearly heatmap visualises the streak.

Stack:

```
Browser (vanilla JS, no framework, no build step)
   │  HTTPS  fetch()  JSON  Bearer JWT
   ▼
Node.js 18 + Express 4  (single process on Render)
   │  TCP + TLS  SQL over the pg protocol  connection pool
   ▼
Neon Serverless PostgreSQL (ap-southeast-1)
```

Three tables: `users`, `tasks`, `daily_logs`. About 1,900 lines of code total.

That smallness is exactly why it's a *good* teaching artifact: every layer of a
real distributed system is present, but small enough to hold in your head.
