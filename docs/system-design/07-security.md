# 07 — Security, A to Z

Security is not a feature you add; it's a property of every layer. This chapter
walks the **OWASP Top 10 (2021)** and maps each item onto Hustle's actual code,
then covers the defence-in-depth layers the app doesn't have yet.

> **Read §7.1 first. There is a live credential in this repository's history.**

## 7.1 🔴 CRITICAL — a production database password is committed

`fix_scores.js` (on `main`, in every clone, in the public GitHub history):

```js
connectionString: 'postgresql://neondb_owner:npg_************@ep-...neon.tech/neondb'
```

That's full read/write/DROP access to the production database, published to the
internet. Automated scanners crawl GitHub for exactly this pattern within
**minutes** of a push.

Required actions, in order:

1. **Rotate the Neon password now** (Neon dashboard → Roles → reset). Rotation is
   the only real fix; deletion is not, because the value is in git history and in
   anyone's existing clone.
2. Update `DATABASE_URL` in Render's environment.
3. Remove the secret from the working tree (this PR does).
4. Optionally purge history (`git filter-repo --replace-text`) and force-push —
   note this rewrites SHAs and breaks existing clones. Rotation matters far more.
5. Prevent recurrence:
   - `gitleaks` or `trufflehog` as a pre-commit hook **and** in CI,
   - enable GitHub **Secret Scanning + Push Protection** (free on public repos),
   - never let a script hardcode a connection string — read `process.env`.

### The general rule

> Anything that grants access — passwords, API keys, tokens, private keys,
> connection strings — belongs in the environment or a secret manager, never in
> source, never in a Docker image layer, never in client-side JS, never in a log
> line.

Maturity ladder: `.env` (gitignored) → platform env vars (Render/Vercel) →
a secret manager with versioning + audit (AWS Secrets Manager, Vault, Doppler) →
short-lived dynamic credentials issued per deploy.

## 7.2 A01 — Broken Access Control

**Status: mostly good.** Every query is scoped by the JWT's user id:

```js
'SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id, req.user.id]
```

Checklist for this class of bug:

- ✅ No IDOR — the `AND user_id` is present on every task read/update/delete.
- ✅ Deny by default — `router.use(auth)` gates whole routers rather than
  per-route opt-in.
- ✅ Identity comes from the signed token, never from `req.body.userId`.
- ⚠️ **Business-logic bypass:** `todayDate` is client-supplied and drives the
  scoring decision `isPast = dateStr < todayStr` (chapter 05 §5.4). Users can
  manipulate their own scores. Low impact for a personal tracker, but it's the
  same class of flaw as a client-supplied price in a checkout API.
- ⚠️ Sequential integer ids are enumerable. Harmless *given* the ownership check —
  but it means the ownership check is your **only** line of defence. Add
  Row-Level Security (chapter 04 §4.7) for defence in depth.
- ⚠️ Unknown API paths fall through to the SPA catch-all and return
  `index.html` with **200** instead of a `404` JSON. Confusing for clients and
  hides typos. Add before the catch-all:
  ```js
  app.use('/api', (req,res) => res.status(404).json({success:false,error:'Not found'}));
  ```

## 7.3 A02 — Cryptographic Failures

| Item | Status |
|---|---|
| Passwords hashed with bcrypt + per-user salt | ✅ (raise cost to 12; prefer argon2id) |
| TLS in transit (browser ↔ Render) | ✅ Render terminates TLS, auto-renews certs |
| TLS to the database | ⚠️ encrypted but **not verified** — see below |
| Secrets in env, not code | ❌ see §7.1 |
| JWT signed with a strong secret | ⚠️ unverifiable from here — make it ≥32 random bytes |
| Sensitive data at rest | Neon encrypts volumes; nothing extra needed here |

### `rejectUnauthorized: false`

```js
ssl: { rejectUnauthorized: false }   // config/db.js AND fix_scores.js
```

This tells Node "accept any certificate". You get encryption without
**authentication** — the classic mistake. An attacker who can intercept traffic
(compromised network path, DNS hijack, rogue egress proxy) presents their own
cert, your app accepts it, and they read and modify every query, plus your
database credentials on the wire.

Fix:

```js
ssl: { rejectUnauthorized: true, ca: process.env.PG_CA_CERT }
// or simply put ?sslmode=verify-full in DATABASE_URL and let pg use the
// system CA store (Neon's certs chain to a public CA, so this Just Works)
```

`sslmode=require` (what the URL currently uses) only means "encrypt"; **`verify-full`**
means "encrypt *and* check the hostname and the chain". Know the difference.

## 7.4 A03 — Injection

**SQL injection: ✅ fully protected.** Every query is parameterised (see chapter
04 §4.6 for *why* that's stronger than escaping).

**XSS: ⚠️ mostly protected, structurally fragile.**

- `Tasks.escapeHtml()` escapes the five dangerous characters before task text is
  interpolated into `innerHTML`. Correct.
- `Heatmap.openPanel()` also uses `innerHTML`, but only with numbers and a
  server-derived date. Safe today; one careless edit from not being.
- The robust fix is `textContent` (or a templating layer that escapes by default)
  plus a **Content-Security-Policy** so injected inline script can't execute at all.

Why XSS matters so much *here*: the JWT is in `localStorage`, so a single
successful injection = full account takeover for 24 hours.

**Other injection surfaces:** none — no shell exec, no `eval`, no template
engine, no file paths built from user input, no LDAP/NoSQL.

## 7.5 A04 — Insecure Design

- **No rate limiting anywhere** (see §7.9) — a design-level omission, not a bug.
- **No abuse limits**: a user can create unlimited tasks; nothing caps rows per
  account.
- **Client-authoritative date** — the business rule trusts the client.
- **No idempotency for rollover** — concurrent calls duplicate data (chapter 03 §3.7).
- **Threat modelling was never done.** Do it once, it takes an hour — see §7.11.

## 7.6 A05 — Security Misconfiguration

### CORS is wide open

```js
app.use(cors());     // ⇒ Access-Control-Allow-Origin: *
```

What CORS actually is: browsers enforce the **Same-Origin Policy** — JS on
`evil.com` may *send* a request to `hustle.onrender.com`, but may not *read* the
response unless the server opts in with `Access-Control-Allow-Origin`. `cors()`
with no options opts in for **everyone**.

Does it matter here? Because auth uses a `Bearer` header rather than cookies,
`evil.com` can't ride your session (it has no token). So this isn't an immediate
account-takeover hole. But it does mean any site can freely script against your
API (probing, credential stuffing, using your server as an oracle), and it will
become a real hole the moment you switch to cookie auth. Also note: `*` and
`credentials: true` are mutually exclusive by spec — a rule that has confused
every developer at least once.

```js
const allowed = (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean);
app.use(cors({
  origin: (o, cb) => (!o || allowed.includes(o)) ? cb(null, true) : cb(new Error('CORS')),
  methods: ['GET','POST','PATCH','DELETE'],
  credentials: true,
  maxAge: 86400,          // cache the preflight for a day
}));
```

**Preflight**: any request that isn't a "simple" one (i.e. has a custom header
like `Authorization`, or uses PATCH/DELETE, or sends `Content-Type: application/json`)
triggers an `OPTIONS` round trip *before* the real request. Almost every Hustle
API call pays that cost — hence `maxAge`.

### No security headers

Add `helmet` (one line) and you get:

| Header | Protects against |
|---|---|
| `Content-Security-Policy` | XSS — whitelist where scripts/styles may load from |
| `Strict-Transport-Security` | SSL-strip; forces HTTPS for `max-age` seconds |
| `X-Content-Type-Options: nosniff` | MIME confusion attacks |
| `X-Frame-Options: DENY` / `frame-ancestors 'none'` | clickjacking |
| `Referrer-Policy: no-referrer` | leaking URLs to third parties |
| `X-Powered-By` **removed** | version fingerprinting (Express sets it by default) |

```js
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"],
    scriptSrc:  ["'self'"],                       // no inline scripts
    styleSrc:   ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
    fontSrc:    ["'self'", 'https://fonts.gstatic.com'],
    connectSrc: ["'self'"],
    frameAncestors: ["'none'"],
  }},
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}));
```

(The `'unsafe-inline'` for styles is needed because `heatmap.js` sets
`style.gridColumnStart` inline — a good example of how CSP forces you to notice
your own patterns. Moving those to CSS custom properties lets you drop it.)

### Other misconfigurations

- `app.disable('x-powered-by')` (or helmet) — stop advertising Express.
- `express.json({ limit: '10kb' })` — the 100 kB default is generous for a
  to-do payload; large-body DoS is cheap to prevent.
- No `trust proxy` setting. Behind Render's proxy, `req.ip` is the proxy's IP —
  which silently breaks per-IP rate limiting. Set `app.set('trust proxy', 1)`.
- Schema DDL executed at boot means the app's DB role needs `CREATE` rights
  permanently (chapter 09 fixes this with a separate migration credential).

## 7.7 A06 — Vulnerable and Outdated Components

Dependencies: `express`, `cors`, `pg`, `bcryptjs`, `jsonwebtoken`, `dotenv`.
Small surface — good. But:

- **No lockfile at the repo root** (only `server/package-lock.json`), and the
  root `build` script runs `npm install`, not `npm ci`. Builds are therefore not
  reproducible: two deploys of the same commit can ship different code.
  `npm ci` + a committed lockfile is the fix.
- **No automated vulnerability scanning.** Add `npm audit --audit-level=high` to
  CI and enable Dependabot/Renovate.
- **Caret ranges are how supply-chain attacks reach you.** `"express": "^4.19.2"`
  will happily install `4.21.x` — or, as noted in chapter 02, behave like v5 if
  the range ever resolves that way. Pin exact versions for a small app, and
  prefer packages published ≥7 days ago (most malicious releases are yanked
  within days).

## 7.8 A07 — Identification & Authentication Failures

Covered in depth in chapter 06. The gaps, ranked:

1. No rate limiting on `/api/auth/login` → **unlimited offline-speed guessing**.
2. No revocation (24 h stateless tokens, no refresh/rotation).
3. Weak password floor (6 chars), no breach-list check.
4. No email verification, no password reset, no 2FA.
5. Token in `localStorage` (XSS-reachable).
6. User enumeration on signup + timing on login.

## 7.9 Rate limiting — the missing layer, explained properly

Right now an attacker can send `/api/auth/login` as fast as your server responds.
Each attempt costs *you* ~100 ms of bcrypt CPU on a single-threaded process —
so this is simultaneously a **credential-stuffing** vector and a **DoS**.

```js
const rateLimit = require('express-rate-limit');
app.set('trust proxy', 1);                       // required behind Render

app.use('/api', rateLimit({ windowMs: 60_000, max: 120 }));          // global
app.use('/api/auth/login',  rateLimit({ windowMs: 15*60_000, max: 5,
          skipSuccessfulRequests: true }));                          // per IP
app.use('/api/auth/signup', rateLimit({ windowMs: 60*60_000, max: 3 }));
```

Know the four algorithms and their trade-offs:

| Algorithm | How it works | Weakness |
|---|---|---|
| **Fixed window** | count per clock minute | 2× burst at the window boundary |
| **Sliding window log** | store every timestamp | exact, memory-hungry |
| **Sliding window counter** | weighted blend of current+previous window | good approximation, cheap ← usual choice |
| **Token bucket** | tokens refill at rate R, burst up to B | allows controlled bursts ← APIs/AWS |
| **Leaky bucket** | fixed drain rate | smooths traffic, queues |

Also limit **per account**, not just per IP (attackers rotate IPs; one victim
account is the target), and return `429` with `Retry-After` + `RateLimit-*`
headers. In-memory counters break with multiple instances → move the store to
Redis when you scale out.

## 7.10 A08/A09/A10 — Integrity, Logging, SSRF

- **A08 Software & Data Integrity** — no CI, no signed builds, no
  Subresource Integrity on the Google Fonts `<link>`. Low risk, easy wins.
- **A09 Logging & Monitoring Failures** — 🔴 **the worst gap after §7.1.**
  Every controller does `catch (error) { res.status(500)... }` and **discards the
  error**. There is no request log, no error log, no alerting. If someone
  attacks you, or if the score logic breaks, you will find out from a user, and
  you will have zero forensic data. See chapter 03 §3.10 and chapter 09.
  Log auth events specifically: login success/failure, signup, password change,
  with IP + user-agent + timestamp.
- **A10 SSRF** — not applicable; the server never fetches a user-supplied URL.
  Keep it that way, and if you ever add webhooks/avatar-by-URL, validate against
  an allowlist and block link-local (`169.254.169.254` — cloud metadata!) and
  private ranges.

## 7.11 Threat model (do this once, in an hour)

**STRIDE** applied to Hustle:

| Threat | Example here | Mitigation |
|---|---|---|
| **S**poofing | forge a JWT | strong `JWT_SECRET`, pinned algorithm |
| **T**ampering | edit `todayDate` to dodge penalties; MITM the DB connection | server-side dates; `verify-full` TLS |
| **R**epudiation | "I never deleted that task" | audit log / event table |
| **I**nformation disclosure | leaked connection string; stack traces; user enumeration | §7.1, generic 500s, generic auth errors |
| **D**enial of service | bcrypt flood; unbounded task creation; huge JSON body | rate limits, body limit, per-account quotas |
| **E**levation of privilege | read another user's tasks | `AND user_id = $2`, plus RLS |

Assets worth protecting, ranked: the database credential → the JWT secret →
users' password hashes → task content (personal, sometimes sensitive) → scores.

## 7.12 Privacy & compliance (briefly, but it counts)

Even a personal tracker stores personal data:

- **Data minimisation** — do you need `email` *and* `username`? Do you need email
  in the JWT payload?
- **Right to export / erasure** — `ON DELETE CASCADE` gives you erasure almost
  free; add a "download my data" endpoint (add-on #8).
- **Retention** — decide how long deleted-account data lingers in backups.
- **Third parties** — the Google Fonts `<link>` sends every visitor's IP to
  Google on page load. Self-hosting the two font files removes that dependency,
  a privacy exposure, and a render-blocking third-party round trip in one move.

## 7.13 Security checklist for this repo

```
🔴 rotate the leaked Neon credential; purge it from the working tree     §7.1
🔴 add structured logging so failures are visible at all                 §7.10
🟠 rate limit /api/auth/* and /api globally                              §7.9
🟠 helmet + CSP + HSTS; disable x-powered-by                             §7.6
🟠 ssl rejectUnauthorized: true (sslmode=verify-full)                    §7.3
🟠 validate every input (zod) — 400 instead of 500 on bad dates/text     §7.4
🟡 lock CORS to known origins                                            §7.6
🟡 server-authoritative dates via users.timezone                         §7.2
🟡 bcrypt cost 12 (or argon2id); password floor 8–12 + breach check      §7.8
🟡 refresh tokens + revocation; move access token out of localStorage    §7.8
🟢 express.json limit, trust proxy, /api 404 handler, SRI on fonts       §7.6
🟢 secret scanning in CI + pre-commit; Dependabot; npm ci with lockfile  §7.1/§7.7
```

---
**Prev:** [06 — Auth](06-auth.md) · **Next:** [08 — Networking A–Z](08-networking.md)
