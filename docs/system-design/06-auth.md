# 06 — Authentication & Authorization

Files: `server/controllers/authController.js`, `server/middleware/auth.js`, `public/js/auth.js`, `public/js/api.js`

## 6.1 The two words people confuse

- **Authentication (AuthN)** — *who are you?* Proving identity. Password check.
- **Authorization (AuthZ)** — *what may you do?* Permission check.
  `WHERE user_id = $2` is authorization.

Hustle does AuthN in `authController` + `middleware/auth.js`, and AuthZ implicitly
in every SQL `WHERE` clause. There are no roles, no permissions — every user can
only ever touch their own rows. That's the simplest correct model and there's
nothing wrong with it.

## 6.2 Password storage — done right

```js
const salt = await bcrypt.genSalt(10);
const hashedPassword = await bcrypt.hash(password, salt);
```

Why each piece matters:

- **Never store plaintext.** Obvious, still happens constantly.
- **Never use a fast hash** (MD5, SHA-256). A GPU does ~10¹⁰ SHA-256/sec — an
  8-char password falls in minutes. Password hashes must be *deliberately slow*.
- **bcrypt** is slow by design: cost factor 10 = 2¹⁰ = 1024 key-expansion
  rounds, ~100 ms. An attacker's brute force is slowed by the same factor.
- **Salt** = random per-user value mixed into the hash. Defeats **rainbow
  tables** (precomputed hash→password maps) and ensures two users with the same
  password get different hashes. bcrypt stores the salt *inside* the output
  string, which is why you never see a separate `salt` column:
  ```
  $2a$10$N9qo8uLOickgx2ZMRZoMye  IjZAgcfl7p92ldGxad68LJZdL17lhWy
  │  │  │ └── 22-char base64 salt ─┘└──── 31-char hash ─────────┘
  │  │  └ cost = 10 (2^10 rounds)
  │  └ bcrypt variant
  ```
- **`bcrypt.compare`** re-derives the hash using the embedded salt and compares
  in constant time. Never `hash === stored` with `==`.

### Three improvements

1. **Cost factor 10 is 2015-era.** Target ~250 ms on your production hardware —
   usually **12** today. Benchmark it: `time node -e "require('bcryptjs').hashSync('x',12)"`.
2. **`bcryptjs` blocks the event loop** (pure JS). Use native `bcrypt`, or better
   **argon2id** (memory-hard, winner of the Password Hashing Competition, resists
   GPU/ASIC attacks that bcrypt only partially does).
3. **bcrypt silently truncates at 72 bytes.** A 100-char passphrase is no
   stronger than its first 72 chars. Cap input length (also prevents a DoS where
   someone posts a 10 MB "password" and burns your CPU).

### The rest of the password policy

```js
if (password.length < 6) return 400;    // the only rule
```

6 characters is weak. Modern guidance (NIST SP 800-63B) is **not** "1 uppercase,
1 symbol" — that produces `Password1!` and users hate it. Instead:

- minimum **8–12** characters, maximum ~128,
- **check against a breached-password list** (`haveibeenpwned` k-anonymity API:
  you send the first 5 chars of the SHA-1 hash, they return all matching
  suffixes — the password never leaves your server),
- allow (encourage) spaces and long passphrases,
- no forced rotation.

### Username/email enumeration

```js
const userCheck = await db.query('SELECT * FROM users WHERE email=$1 OR username=$2');
if (userCheck.rows.length) return 'User with this email or username already exists';
```

This tells an attacker whether an email is registered — useful for targeted
phishing and credential stuffing. Login correctly returns a generic
`'Invalid credentials'` for both unknown-user and wrong-password (**good** — many
apps leak here). Signup can't fully hide it (the user needs feedback), but you
can send a "someone tried to register with your email" mail instead of a direct
answer. Know the trade-off: usability vs enumeration; most products accept the leak
on signup and never on login.

There's also a **timing** leak on login: unknown email returns *before* the
~100 ms bcrypt compare, so response time distinguishes the two cases. Mitigate by
comparing against a dummy hash when the user doesn't exist.

Finally, that query is `SELECT *` — it pulls the password hash into memory to
answer an existence question. `SELECT 1 ... LIMIT 1` is both faster and safer.
And a race exists between the check and the `INSERT`; the `UNIQUE` constraint is
what actually saves you (a `23505` error → currently a generic 500; catch it and
return 400).

## 6.3 JWT internals

```js
jwt.sign({ id, username, email }, process.env.JWT_SECRET, { expiresIn: '24h' });
```

A JWT is three base64url segments joined by dots:

```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 . eyJpZCI6MSwiaWF0IjoxNzU0Nzg... . 4f7Hs2...
└──────── HEADER ────────┘             └──────── PAYLOAD ────────┘     └ SIGNATURE ┘
{"alg":"HS256","typ":"JWT"}            {"id":1,"username":"neo",
                                        "email":"a@b.c","iat":...,"exp":...}
signature = HMAC-SHA256(base64(header) + "." + base64(payload), SECRET)
```

**The payload is base64, not encryption.** Anyone holding the token can read it —
paste one into jwt.io and see. So: never put secrets in a JWT. Hustle puts
`email` in there, which is mildly unnecessary PII in a value that sits in
`localStorage` and travels in every request log.

The signature is what makes it trustworthy: without the secret you cannot forge a
payload. HS256 is **symmetric** (same secret signs and verifies) — fine for a
monolith. RS256/EdDSA are **asymmetric**: a private key signs, and many services
verify with the public key. You switch when a second service needs to validate
tokens without being able to mint them.

### The classic JWT attacks (and whether Hustle is safe)

| Attack | Mechanism | Hustle |
|---|---|---|
| `alg: none` | attacker sets header `alg:none`, strips signature | ✅ safe — `jsonwebtoken@9` rejects it by default |
| Algorithm confusion | RS256 token replayed as HS256 using the public key as HMAC secret | ✅ N/A (HS256 only) — but you should still pass `{ algorithms:['HS256'] }` to `verify` |
| Weak secret | brute-force the HMAC secret offline (hashcat) | ⚠️ depends entirely on your `JWT_SECRET` — must be ≥32 random bytes: `openssl rand -base64 48` |
| Expiry ignored | verifying without checking `exp` | ✅ `jwt.verify` enforces `exp` automatically |
| No revocation | stolen token valid until expiry | ❌ **real gap** — see below |

### The fundamental JWT trade-off: statelessness vs revocation

Stateless means the server stores nothing — any instance can verify any token
with just the secret. That's what makes horizontal scaling trivial (chapter 10).

The price: **you cannot log someone out.** `Auth.logout()` deletes the token from
`localStorage` — but if it was already copied, it works for the rest of its 24
hours. Password change? Old tokens still valid. Account deleted? Token still
verifies, and `req.user.id` points at a row that no longer exists (`/me` 404s,
but task inserts would fail on the FK).

The standard resolution is the **two-token pattern**:

```
access token   15 min,  JWT,  kept in memory (JS variable)
refresh token   30 day, opaque random 256-bit string, stored HASHED in a
                        refresh_tokens table, sent as HttpOnly Secure
                        SameSite=Strict cookie scoped to /api/auth/refresh
```

- Access token expiry is short, so the revocation window is 15 minutes.
- The refresh token is in the database, so logout/ban/password-change = delete
  the row. Real revocation.
- **Rotation**: each refresh issues a new refresh token and invalidates the old.
  If an old one is ever reused, that's proof of theft → revoke the whole family
  ("reuse detection").
- Keep a `token_version` integer on `users`; bump it on password change and put
  it in the access token — instant invalidation of all access tokens too.

That's the design to know cold; it comes up in every backend interview.

## 6.4 Where to store the token (the real debate)

| | `localStorage` (Hustle) | HttpOnly cookie |
|---|---|---|
| XSS steals it? | **Yes** — any injected script reads it | No — JS cannot read it |
| CSRF risk? | No — not sent automatically | **Yes** — needs `SameSite` + CSRF token |
| Works cross-domain (API on another host)? | Easily | Needs CORS credentials + `SameSite=None; Secure` |
| Mobile/native clients | Easy | Awkward |

The honest answer: **if you have XSS, you have lost either way** (an attacker
with script execution can just *use* the cookie via `fetch`, even if they can't
read it). But HttpOnly raises the bar from "silently exfiltrate a 24 h token" to
"must run attacks live in the victim's browser". Best practice today:

```
access token  → memory only (a JS variable; gone on refresh, re-obtained via /refresh)
refresh token → HttpOnly; Secure; SameSite=Strict; Path=/api/auth/refresh
```

Hustle's escapeHtml (chapter 02) is currently the only thing standing between a
malicious task title and your token. Add a **CSP** header as defence in depth.

## 6.5 The auth middleware, line by line

```js
const authHeader = req.header('Authorization');
if (!authHeader || !authHeader.startsWith('Bearer ')) return 401;
const token = authHeader.replace('Bearer ', '');
const decoded = jwt.verify(token, process.env.JWT_SECRET);
req.user = decoded;
next();
```

Correct in shape (fail-closed, prefix-checked, attaches to `req`). Four nits:

1. `.replace('Bearer ', '')` replaces the **first occurrence anywhere**; use
   `authHeader.slice(7)` after the prefix check. Not exploitable here, but sloppy.
2. Pass `{ algorithms: ['HS256'], issuer, audience }` to `verify` — pin
   everything you can. Never let the token choose its own verification algorithm.
3. **401 vs 403.** Both cases return 401. Semantically: 401 = "I don't know who
   you are" (missing/invalid/expired token) — correct here; 403 = "I know you,
   you may not do this". Also, the client can't distinguish *expired* from
   *invalid*, so it can't auto-refresh. Return an error code:
   `{ error:'token_expired' }` vs `{ error:'token_invalid' }`.
4. `req.user` is the **token payload**, not a database row. It's a snapshot from
   up to 24 h ago: if the user changed their username, `req.user.username` is
   stale. Only `req.user.id` is safely used — and thankfully that's all the app
   actually uses. Keep JWT payloads minimal (`{ sub, tv, iat, exp }`) for exactly
   this reason.

## 6.6 What's missing from the auth system entirely

| Missing | Impact | Effort |
|---|---|---|
| **Rate limiting on login** | unlimited password guesses, at 100 ms each — chapter 07 | 30 min |
| Account lockout / progressive delay | credential stuffing | 1 h |
| Email verification | anyone can register `ceo@company.com` | half a session |
| Password reset flow | forget your password = account gone forever | half a session |
| 2FA (TOTP) | phishing/credential-stuffing resistance | 1 session |
| Session listing / "log out everywhere" | needs the refresh-token table | comes free with §6.3 |
| Audit log of logins (ip, ua, time) | breach forensics | 1 h |
| OAuth / "Sign in with Google" | no password to steal at all | 1 session |
| CAPTCHA / proof-of-work on signup | bot registrations | 1 h |

The password-reset flow is the one users notice first, and it's the one most
often built insecurely. The correct shape:

```
POST /api/auth/forgot { email }
  → ALWAYS respond 200 "if that account exists we've sent a link"  (no enumeration)
  → generate 32 random bytes; store SHA-256(token) + expires_at (15 min) + used_at
  → email the RAW token in a link
POST /api/auth/reset { token, newPassword }
  → look up by hash, check not expired, not used, single-use it
  → update password, bump token_version, delete all refresh tokens, notify by email
```

Store the **hash** of the reset token, not the token: a leaked database must not
grant account takeover. Same reasoning as password hashing.

---
**Prev:** [05 — Domain Logic](05-domain-logic.md) · **Next:** [07 — Security A–Z](07-security.md)
