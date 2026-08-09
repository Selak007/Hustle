# 14 — Glossary & Self-Test Drills

## Part A — Glossary

Every term used in this guide, defined in one line, with where it appears in
Hustle.

### Architecture

| Term | Definition |
|---|---|
| **Three-tier architecture** | Presentation / application / data, each independently scalable. Hustle's exact shape. |
| **Monolith** | One deployable containing all functionality. Hustle. Usually the correct starting point. |
| **Microservices** | Independently deployable services per bounded context. Trades simplicity for team/scale independence. |
| **SPA** | Single Page Application: one HTML shell, JS swaps views without full page loads. |
| **CSR / SSR / SSG** | Rendering on the client / server / at build time. Hustle is CSR. |
| **MVC** | Model-View-Controller. Hustle has routes+controllers; the "model" is raw SQL. |
| **Service layer** | Business logic isolated from HTTP and SQL. Missing here; recommended in ch. 03. |
| **Repository pattern** | All data access behind an interface, so storage can change. Missing here. |
| **Functional core, imperative shell** | Pure logic surrounded by a thin I/O layer. How to make `computeDayScore` testable. |
| **Pub/sub** | Publishers emit events; subscribers react. Decouples `Tasks` from `Heatmap`. |
| **Event bus** | In-process pub/sub. `document.dispatchEvent(new CustomEvent(...))`. |
| **CQRS** | Separate write model from read model. `daily_logs` is a read model. |
| **Event sourcing** | Store facts, derive state. Add-on #14. |
| **Coupling / cohesion** | How much modules depend on each other / how focused each is. |

### Frontend

| Term | Definition |
|---|---|
| **DOM / CSSOM** | Tree representations of HTML / CSS the browser builds before rendering. |
| **Critical rendering path** | HTML+CSS → render tree → layout → paint → composite. |
| **Reflow vs repaint** | Recomputing geometry (expensive) vs redrawing pixels (cheaper). |
| **Event loop** | Single thread; drains the microtask queue fully between macrotasks. |
| **Microtask / macrotask** | Promise callbacks / `setTimeout`, I/O, DOM events. |
| **Event delegation** | One listener on a parent, using bubbling. Fixes the heatmap's 365 listeners. |
| **Event propagation** | Capture → target → bubble. |
| **Optimistic UI** | Update the view before the server confirms; roll back on failure. `tasks.js` does this manually. |
| **Module pattern** | Object literal on `window` as a namespace. Hustle's approach; ES modules are the upgrade. |
| **localStorage / sessionStorage** | JS-readable browser storage. Holds the JWT here → XSS-reachable. |
| **Service Worker** | A proxy between the page and the network; enables offline. Add-on #6. |
| **PWA** | Installable, offline-capable web app. |
| **Core Web Vitals** | LCP (loading), CLS (stability), INP (responsiveness). |

### Backend

| Term | Definition |
|---|---|
| **Middleware** | `(req,res,next)` link in a chain-of-responsibility. Order is behaviour. |
| **Router** | A mountable mini-app grouping related routes. |
| **libuv** | Node's event loop + thread pool for fs/dns/crypto. |
| **Blocking the event loop** | Synchronous CPU work stalling all requests. `bcryptjs` does this. |
| **Graceful shutdown** | On SIGTERM: stop accepting, drain in-flight, close pools, exit. |
| **Health check** | `/healthz` (liveness: restart me) vs `/readyz` (readiness: route to me). |
| **12-factor app** | Twelve rules for portable, scalable services. Scorecard in ch. 09. |
| **Idempotency** | Doing it twice equals doing it once. Required for anything retryable. |
| **Structured logging** | Machine-parsable JSON log lines instead of prose. |
| **Correlation / request id** | An id threaded through logs so one request can be traced. |

### Data

| Term | Definition |
|---|---|
| **Normalization (1NF/2NF/3NF)** | Removing redundancy so each fact lives in one place. |
| **Denormalization** | Deliberately duplicating/precomputing for read speed. `daily_logs`. |
| **Primary / foreign key** | Row identity / a reference enforcing referential integrity. |
| **Index (B-tree, GIN)** | Sorted structure for O(log n) lookup / inverted index for full-text. |
| **Composite index** | Multi-column; usable only left-to-right (leftmost-prefix rule). |
| **Sargable** | A predicate an index can seek on. `EXTRACT(YEAR FROM col)=x` is not. |
| **Query plan / EXPLAIN** | The engine's execution strategy; `Seq Scan` vs `Index Scan`. |
| **ACID** | Atomicity, Consistency, Isolation, Durability. |
| **Transaction** | All-or-nothing unit of work: BEGIN … COMMIT/ROLLBACK. |
| **Isolation levels** | Read Committed (Postgres default) → Repeatable Read → Serializable. |
| **Lost update** | Two read-modify-writes interleave; one is silently overwritten. |
| **Dirty / non-repeatable / phantom read** | The three anomalies isolation levels prevent. |
| **Optimistic vs pessimistic locking** | Version-check-and-retry vs `SELECT … FOR UPDATE`. |
| **Advisory lock** | Application-defined Postgres lock; `pg_advisory_xact_lock(key)`. |
| **Upsert** | `INSERT … ON CONFLICT DO UPDATE`. Used for `daily_logs`. |
| **Connection pool** | Reused warm DB connections. `pg.Pool`; PgBouncer at scale. |
| **N+1 query** | One query per row in a loop instead of one set-based query. Rollover. |
| **Prepared / parameterised statement** | SQL and data sent separately → SQL injection is structurally impossible. |
| **Migration** | Versioned, ordered schema change, applied as a deploy step. |
| **Expand/migrate/contract** | Zero-downtime schema change in three deploys. |
| **RLS** | Row-Level Security: the database enforces per-tenant visibility. |
| **Partitioning / sharding** | Splitting a table within one DB / across many DBs. |
| **Shard key** | The column you split on. `user_id` here — cleanly, since nothing joins across users. |
| **PITR / RPO / RTO** | Point-in-time recovery / max data loss / max downtime. |

### Security

| Term | Definition |
|---|---|
| **AuthN vs AuthZ** | Who are you vs what may you do. |
| **Hashing vs encryption** | One-way vs reversible. Passwords are hashed, never encrypted. |
| **Salt** | Random per-user value defeating rainbow tables. Embedded in the bcrypt string. |
| **Pepper** | A secret added to all hashes, stored outside the DB. |
| **bcrypt / argon2id** | Deliberately slow (and, for argon2, memory-hard) password hashes. |
| **Cost factor** | bcrypt's work parameter; 12 ≈ 250 ms today. |
| **JWT** | header.payload.signature; base64, **not encrypted**; stateless. |
| **HS256 vs RS256** | Symmetric HMAC vs asymmetric signature. |
| **Refresh token rotation** | Each refresh issues a new token; reuse of an old one implies theft. |
| **XSS** | Injected script running in your origin → steals `localStorage`. |
| **CSRF** | A third-party site causing an authenticated request via automatic cookies. |
| **SQL injection** | Data interpreted as SQL. Prevented by parameterisation. |
| **IDOR** | Accessing another user's object by id. Prevented by `AND user_id = $2`. |
| **SSRF** | Making the server fetch an attacker-chosen URL (e.g. cloud metadata). |
| **SOP / CORS** | Browsers block cross-origin *reads* unless the server opts in. |
| **Preflight** | The `OPTIONS` request before non-simple cross-origin calls. |
| **CSP / HSTS** | Whitelist script sources / force HTTPS. |
| **Rate limiting** | Fixed window, sliding window, token bucket, leaky bucket. |
| **Enumeration** | Learning which accounts exist from differing responses or timings. |
| **Defence in depth** | Multiple independent layers, because one will fail. |
| **STRIDE** | Spoofing, Tampering, Repudiation, Info disclosure, DoS, Elevation of privilege. |
| **Least privilege** | Every credential gets the minimum rights it needs. |

### Networking

| Term | Definition |
|---|---|
| **RTT** | Round-trip time. The currency of perceived latency. |
| **TCP handshake** | SYN → SYN/ACK → ACK; one RTT before data. |
| **TLS handshake** | 1 RTT (1.3) / 2 RTT (1.2); provides encryption + authentication + integrity. |
| **Forward secrecy** | Ephemeral keys, so past traffic stays safe if the key later leaks. |
| **SNI / ALPN** | Which hostname / which protocol, negotiated during TLS. |
| **`sslmode=require` vs `verify-full`** | Encrypt only vs encrypt + verify chain and hostname. |
| **Keep-alive** | Reusing a TCP connection for multiple requests. |
| **Head-of-line blocking** | One stalled item blocking everything behind it. |
| **HTTP/2 / HTTP/3** | Multiplexed streams over TCP / over QUIC (UDP). |
| **Idempotent / safe methods** | Repeatable without extra effect / no side effects at all. |
| **ETag / 304** | Content validator enabling a bodyless "not modified" response. |
| **Cache-Control** | `no-store`, `no-cache`, `private`, `max-age`, `immutable`. |
| **CDN / edge** | Geographically distributed caches near users. |
| **Reverse proxy / load balancer** | Fronts your app / spreads traffic across instances. |
| **Sticky session** | Pinning a user to one instance. Unnecessary when stateless. |
| **SSE vs WebSocket** | Server→client stream over HTTP vs full-duplex protocol. |

### Scaling & reliability

| Term | Definition |
|---|---|
| **Vertical / horizontal scaling** | Bigger box / more boxes. |
| **Stateless service** | Stores nothing locally, so any instance can serve any request. |
| **Cache-aside / write-through / write-behind** | Populate on miss / write both / write cache then flush. |
| **Thundering herd** | Many clients hitting a cold key or retrying in lockstep. |
| **Jitter** | Randomised delay added to retries/TTLs to break synchronisation. |
| **Circuit breaker** | Stop calling a failing dependency; closed → open → half-open. |
| **Bulkhead** | Isolated resource pools so one workload can't starve another. |
| **Backpressure / load shedding** | Slowing producers / rejecting work cheaply under overload. |
| **Graceful degradation** | Partial failure yields a reduced but working experience. |
| **CAP theorem** | Under partition, choose consistency or availability. |
| **Eventual consistency** | Replicas converge over time; reads may be stale. |
| **Replication lag** | The window in which a read replica is behind the primary. |
| **At-least-once / exactly-once** | Delivery guarantees; "exactly once" = at-least-once + idempotent consumers. |
| **Dead-letter queue** | Where messages that repeatedly fail are parked for inspection. |
| **Golden signals** | Latency, traffic, errors, saturation. |
| **SLI / SLO / SLA / error budget** | Measured / targeted / contracted reliability, and how much you may burn. |

---

## Part B — Drills

Answer out loud, in your own words. If you can't, the chapter is linked.

### Level 1 — Fundamentals
1. Trace what happens between clicking a checkbox and the score updating. Name every layer. *(ch. 01 §1.3)*
2. Why are `<script>` tags at the bottom of `index.html`? What would `defer` change? *(02)*
3. What does `express.json()` do, and what breaks if it's registered after the routers? *(03)*
4. Why is the password column 255 chars when bcrypt output is always 60? *(04)*
5. What exactly is stored in the JWT, and who can read it? *(06)*
6. Why is `WHERE id=$1 AND user_id=$2` two conditions instead of one? *(04 §4.7)*
7. What's the difference between `DATE`, `TIMESTAMP`, and `TIMESTAMPTZ`? *(04)*
8. Why does the app send `todayDate` from the browser at all? *(05 §5.4)*

### Level 2 — Applied
9. `EXTRACT(YEAR FROM log_date) = $2` — why can't the index help, and how do you rewrite it? *(04 §4.4)*
10. Two browser tabs open the app simultaneously. What goes wrong, and why? *(05 §5.2)*
11. The process crashes halfway through rollover. What is the state of the data? *(03 §3.5)*
12. Why is `PATCH /:id/complete` not idempotent, and why does that matter? *(03 §3.7)*
13. Explain why parameterised queries stop SQL injection but string escaping is weaker. *(04 §4.6)*
14. `rejectUnauthorized: false` — what protection is lost, and what attack does it enable? *(07 §7.3)*
15. Why does XSS matter *more* here than in an app using HttpOnly cookies? *(06 §6.4)*
16. How would you cut three HTTP round trips per checkbox to one? *(10 §10.4)*
17. `daily_logs` violates 3NF. Why is that acceptable, and what does it cost you? *(04 §4.2)*
18. What does `types.setTypeParser(1082, v => v)` fix, and why did the bug happen? *(04 §4.3)*

### Level 3 — Design
19. Design server-side rollover for 100k users across 40 timezones. Scheduling, locking, idempotency, failure handling. *(05 §5.2, 10 §10.7)*
20. Add "log out on all devices". What has to change, and what do you give up? *(06 §6.3)*
21. Scale to 10M users. What breaks first, second, third? What's your shard key and why is it easy here? *(10)*
22. Add real-time sync across devices. Why does a second app instance break your first design? *(10, 13 #9)*
23. Rename `tasks.text` → `tasks.title` with zero downtime. Write the deploy sequence. *(09 §9.3)*
24. The heatmap is slow for a user with 10 years of history. Diagnose and fix at three layers. *(08 §8.7, 10)*
25. Design recurring tasks. Materialise ahead or generate on read? Defend your choice. *(13 #10)*
26. Someone reports "my score is wrong". You have no logs. What do you add, in what order? *(09 §9.5)*

### Level 4 — Judgement
27. Which three of the 35 audit findings would you fix first, and why those? *(12)*
28. Argue *against* migrating this app to React. Then argue for it. *(02)*
29. When would you split this monolith? Give a concrete trigger, not a vibe. *(10 §10.10)*
30. You have one week. Maximise learning per hour: which add-ons, in what order? *(13)*

### Hands-on exercises
- **E1.** Extract `computeDayScore` as a pure function and write the five tests from ch. 11 §11.2. Run them under `TZ=Asia/Kolkata` and `TZ=America/New_York`.
- **E2.** Reproduce the concurrent-rollover duplication bug with two parallel `fetch` calls. Fix it with `pg_advisory_xact_lock`. Prove it with a test.
- **E3.** Run `EXPLAIN (ANALYZE, BUFFERS)` on the heatmap query before and after making it sargable. Record both plans.
- **E4.** Add `pino` request logging and a central error handler. Break something on purpose and read the log.
- **E5.** Measure the checkbox click in DevTools' Network tab. Implement the single-round-trip version. Measure again. Write down both numbers.
- **E6.** Add `helmet` with a strict CSP. Note everything that breaks (inline styles in `heatmap.js`, the Google Fonts link) and fix each properly rather than loosening the policy.

---

**Prev:** [13 — Add-Ons Roadmap](13-addons-roadmap.md) · **Index:** [README](README.md)
