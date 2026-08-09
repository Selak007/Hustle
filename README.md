# Hustle

Daily task manager and progress tracker with a GitHub-style contribution heatmap.

Add today's missions, tick them off (+5 each), plan tomorrow, and let unfinished
tasks roll over automatically. Missed days cost points. A yearly heatmap shows
the streak.

## Stack

```
Browser (vanilla JS, no build step)  →  Node 18+ / Express  →  PostgreSQL (Neon)
```

- `public/` — frontend: `index.html`, `css/style.css`, `js/{api,auth,tasks,heatmap,app}.js`
- `server/` — Express API: `routes/` → `controllers/` → `config/db.js`
- `server/db/schema.sql` — three tables: `users`, `tasks`, `daily_logs`
- `fix_scores.js` — one-off repair script that recomputes `daily_logs` from `tasks`

## Running locally

```bash
cp server/.env.example server/.env    # then fill in DATABASE_URL and JWT_SECRET
cd server && npm install
cd .. && npm start                    # http://localhost:3000
```

The schema is created automatically on boot (`CREATE TABLE IF NOT EXISTS`).

Any Postgres works; a local one is easiest:

```bash
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres --name hustle-db postgres:16
# DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
```

(Local Postgres has no TLS by default — drop the `ssl` option in
`server/config/db.js` or use `?sslmode=disable` when developing against it.)

## API

All endpoints except signup/login require `Authorization: Bearer <jwt>`.
Every response is `{ success: true, data }` or `{ success: false, error }`.

| Method | Path | Body / Query |
|---|---|---|
| POST | `/api/auth/signup` | `{username, email, password}` |
| POST | `/api/auth/login` | `{email, password}` |
| GET | `/api/auth/me` | – |
| GET | `/api/tasks` | `?date=YYYY-MM-DD` |
| POST | `/api/tasks` | `{text, targetDate, todayDate}` |
| PATCH | `/api/tasks/:id/complete` | `{todayDate}` |
| DELETE | `/api/tasks/:id` | `{todayDate}` |
| POST | `/api/tasks/rollover` | `{todayDate}` |
| GET | `/api/stats/heatmap` | `?year=YYYY` |
| GET | `/api/stats/summary` | – |
| POST | `/api/stats/plan-tomorrow` | `{todayDate}` |

## Deployment

Render, from `main`:

- Build: `npm run build` (`cd server && npm install`)
- Start: `npm start` (`node server/server.js`)
- Environment: `DATABASE_URL`, `JWT_SECRET` (`PORT` is injected)

## Documentation

**[docs/system-design/](docs/system-design/README.md)** — a 14-chapter walkthrough
of every system-design concept in this codebase, from fundamentals to advanced:
architecture, frontend, backend, data modelling, the domain/timezone logic,
auth, security, networking, deployment, scaling, testing, a
[full code audit](docs/system-design/12-code-audit.md), and an
[enhancement roadmap](docs/system-design/13-addons-roadmap.md).

## Security note

Never commit `server/.env`. Secrets belong in the environment (Render's
dashboard locally in `.env`), never in source. If a credential is ever committed,
**rotate it** — removing the file does not un-publish it from git history.
