# 08 — Networking, A to Z

Everything between "user clicks" and "bytes arrive", grounded in what Hustle
actually does on the wire.

## 8.1 The layered model

```
Application   HTTP, DNS, TLS-as-used-by-HTTPS   ← your fetch() lives here
Transport     TCP (reliable, ordered) / UDP (fast, lossy) / QUIC
Network       IP — addressing and routing between hosts
Link          Ethernet / Wi-Fi — frames on the local segment
```

Every request Hustle makes traverses all four, twice.

## 8.2 DNS — turning a name into an address

```
browser cache → OS cache → router → ISP recursive resolver
   → root (.)  → TLD (.com)  → authoritative NS for onrender.com  → A/AAAA record
```

- Record types you should know: **A** (IPv4), **AAAA** (IPv6), **CNAME** (alias),
  **MX** (mail), **TXT** (verification/SPF/DKIM), **NS**, **CAA** (which CAs may
  issue certs for you).
- **TTL** controls caching. Low TTL = fast failover, more lookups. Before a
  planned migration, lower the TTL a day ahead.
- **A DNS lookup is a full round trip before you've sent a single byte of HTTP.**
  That's why `index.html` has `<link rel="preconnect" href="https://fonts.gstatic.com">` —
  it starts DNS + TCP + TLS to the font host early, in parallel with parsing.
- Hustle touches three names: your Render host, `fonts.googleapis.com`,
  `fonts.gstatic.com`. Self-hosting the fonts removes two.

Debugging: `dig +trace hustle.onrender.com`, `nslookup`, `curl -v`.

## 8.3 TCP — reliability, and the handshake tax

```
client                server
  │──── SYN ─────────▶│
  │◀─── SYN/ACK ──────│      1 RTT before any data can flow
  │──── ACK ─────────▶│
  │──── HTTP GET ────▶│
```

Concepts that matter in practice:

- **RTT is the currency.** Mumbai → Singapore is ~60 ms. Every extra round trip
  is 60 ms of user-perceived latency, and no amount of server optimisation
  recovers it. This is why round-trip *count* (chapter 01 §1.3: three per
  checkbox click) matters more than server CPU here.
- **Keep-alive** (`Connection: keep-alive`, default in HTTP/1.1) reuses the
  connection, so only the first request pays the handshake. Node's `http.Agent`
  does this for outbound calls; the `pg` Pool does the equivalent for Postgres.
- **Slow start / congestion control**: TCP ramps up its window gradually, so the
  first ~14 kB is cheap and large payloads take extra RTTs. Keeping the critical
  CSS/JS small has a real, measurable effect.
- **Head-of-line blocking**: one lost segment stalls everything behind it on that
  connection. HTTP/2 fixes this at the stream level but not at TCP level; QUIC
  (HTTP/3, over UDP) fixes it properly.
- **Nagle's algorithm** batches small writes; combined with delayed ACKs it can
  add ~40 ms. Node sets `TCP_NODELAY` by default — good.

## 8.4 TLS — encryption, authentication, integrity

```
ClientHello  (TLS versions, cipher suites, SNI=hostname, ALPN=h2/http1.1)
ServerHello  (chosen cipher, certificate chain)
Key exchange (ECDHE — ephemeral, gives FORWARD SECRECY)
Finished     → symmetric AES-GCM/ChaCha20 session keys
```

- **TLS 1.3** = 1 RTT (0-RTT on resumption), removed all the broken ciphers.
  TLS 1.2 = 2 RTT. Always allow 1.3.
- **What the certificate proves**: that the holder of the private key controls
  this hostname, attested by a CA your OS trusts. Encryption without this check
  is worthless — which is exactly why `rejectUnauthorized: false` on the
  Postgres connection (chapter 07 §7.3) is a real bug.
- **Forward secrecy**: ephemeral keys mean a future compromise of the server key
  can't decrypt recorded past traffic.
- **SNI** lets one IP serve many hostnames — how Render hosts thousands of apps
  on shared load balancers.
- **Termination**: Render terminates TLS at its edge; traffic to your container
  is plaintext inside their network. Know where your encryption boundary is. In
  a zero-trust design you'd use mTLS all the way to the app.
- **HSTS** (`Strict-Transport-Security`) tells the browser "only ever use HTTPS
  for this host" — defeats SSL-strip downgrade attacks. Not currently set.

## 8.5 HTTP — the protocol itself

### Versions

| | Transport | Multiplexing | Header compression |
|---|---|---|---|
| HTTP/1.1 | TCP | ❌ (6 parallel conns per origin) | ❌ plaintext |
| HTTP/2 | TCP | ✅ streams over one conn | ✅ HPACK |
| HTTP/3 | QUIC/UDP | ✅ no TCP HOL blocking | ✅ QPACK |

Render serves HTTP/2 automatically. Under HTTP/1.1, Hustle's five separate
`<script>` tags would compete for six connection slots — bundling would matter a
lot. Under HTTP/2 they're multiplexed, so bundling matters less (but still helps
compression ratios).

### Methods and their properties

| Method | Safe (no side effect) | Idempotent | Cacheable |
|---|---|---|---|
| GET | ✅ | ✅ | ✅ |
| POST | ❌ | ❌ | rarely |
| PUT | ❌ | ✅ | ❌ |
| PATCH | ❌ | ✗ not required | ❌ |
| DELETE | ❌ | ✅ | ❌ |

Hustle's `PATCH /:id/complete` **toggles**, so it is neither safe nor idempotent —
a retry undoes it. `PUT {completed:true}` would be idempotent and is the better
design (chapter 03 §3.7).

### Status codes worth using correctly

```
200 OK              201 Created (+ Location header)   204 No Content
304 Not Modified    ← caching; Hustle never uses it
400 Bad Request     401 Unauthorized (= unauthenticated)   403 Forbidden
404 Not Found       409 Conflict (duplicate email!)    422 Unprocessable
429 Too Many Requests (+ Retry-After)   ← needed once you add rate limiting
500 Internal        502 Bad Gateway     503 Unavailable    504 Gateway Timeout
```

Hustle uses 200/201/400/401/404/500. Missing and worth adding: **409** for
duplicate signup (currently 400), **429** for rate limits, **304** for the
heatmap, **422** for validation detail.

### Headers you should be able to explain

```
Request:  Authorization: Bearer <jwt>      Content-Type: application/json
          Accept, Accept-Encoding: gzip, br, User-Agent, Origin,
          If-None-Match (ETag), Cookie
Response: Content-Type, Content-Length / Transfer-Encoding: chunked,
          Cache-Control, ETag, Last-Modified, Set-Cookie,
          Access-Control-Allow-Origin, Strict-Transport-Security, Content-Security-Policy
```

## 8.6 CORS and the Same-Origin Policy — precisely

**Origin** = scheme + host + port. `https://a.com` ≠ `http://a.com` ≠
`https://a.com:8443` ≠ `https://sub.a.com`.

The Same-Origin Policy is a **browser** rule: script from origin A may send a
request to origin B, but may not read the response unless B says so. (It is not
a server-side protection; `curl` ignores all of it.)

**Preflight** — for anything non-"simple", the browser first sends:

```
OPTIONS /api/tasks HTTP/1.1
Origin: https://app.example.com
Access-Control-Request-Method: PATCH
Access-Control-Request-Headers: authorization, content-type

→ 204
Access-Control-Allow-Origin: https://app.example.com
Access-Control-Allow-Methods: GET,POST,PATCH,DELETE
Access-Control-Allow-Headers: authorization,content-type
Access-Control-Max-Age: 86400
```

Because Hustle sends `Authorization` and `Content-Type: application/json`,
**every** API call would be preflighted — *if* the frontend were on a different
origin. It isn't: `BASE_URL = ''` in `api.js` means all requests are
**same-origin relative paths** to the very server that served the page. So in
production CORS is not exercised at all. It exists for local development where
you might open the HTML from a file or another port.

That's a genuinely elegant consequence of serving the frontend from the API
server: no CORS, no preflight round trips, no cookie-domain problems. The
trade-off (no CDN for static assets) is discussed in §8.8.

## 8.7 Caching — the biggest untapped win

Currently **nothing** is cached: no `Cache-Control`, no `ETag` on API responses,
and `express.static` sends only weak defaults. So every page load re-downloads
all five JS files and the CSS, and every checkbox click refetches an entire
year of heatmap data.

### The layers

```
Browser memory/disk cache → Service Worker → CDN/edge → reverse proxy → app cache → DB cache
```

### The headers, and how to choose

```
Cache-Control: no-store                      # never cache (auth responses)
Cache-Control: no-cache                      # cache, but revalidate every time
Cache-Control: private, max-age=0, must-revalidate   # per-user API data
Cache-Control: public, max-age=31536000, immutable   # hashed static assets
```

**Validators** let a cached copy be reused cheaply:

```
Server: ETag: "a1b2c3"            (a hash of the body)
Client: If-None-Match: "a1b2c3"
Server: 304 Not Modified          (no body — saves bandwidth, not the round trip)
```

### Concrete plan for Hustle

1. **Static assets** — build with content-hashed filenames
   (`app.4f2c9a.js`) and serve `max-age=31536000, immutable`. `index.html` itself
   gets `no-cache` so new hashes are picked up instantly. This is the standard
   **cache-busting** pattern and it makes repeat visits nearly instant.
2. **Heatmap** — add an ETag derived from `MAX(updated_at)` for the user-year, or
   simply `Cache-Control: private, max-age=30`. Better still, stop refetching:
   have `PATCH /tasks/:id/complete` return the updated day log and score, and
   patch the single cell client-side. **Three round trips per click → one.**
3. **Historical years never change** — `/api/stats/heatmap?year=2024` can be
   `max-age=86400` for any past year.
4. **Never cache** `/api/auth/*` — add `Cache-Control: no-store`.

### Cache invalidation strategies (the "hard problem")

- **TTL** — simplest; accept staleness for a bounded window.
- **Write-through / write-behind** — update the cache when you update the DB.
- **Explicit purge** — delete the key on write. Needs discipline.
- **Versioned keys** — `heatmap:u42:2026:v7`; bump the version instead of purging.
  No invalidation race, at the cost of garbage.

Note that `daily_logs` is itself a cache (a precomputed aggregate), and
`fix_scores.js` is a cache-rebuild tool. You've already met this problem.

## 8.8 CDNs, load balancers, and reverse proxies

- **Reverse proxy** (nginx, Render's edge) — sits in front of your app: TLS
  termination, compression, static file serving, buffering slow clients,
  rate limiting, request routing. Node is not the best tool for serving static
  bytes; a proxy or CDN is.
- **Load balancer** — spreads traffic across instances. Algorithms: round-robin,
  least-connections, IP-hash (sticky). Because Hustle is **stateless** (JWT, no
  server session), *any* algorithm works and no sticky sessions are needed —
  that's the practical payoff of chapter 06's design.
- **CDN** — caches static assets at ~hundreds of PoPs near users. For a user in
  India hitting a Singapore origin, a CDN turns a 60 ms asset fetch into ~5 ms.
  Hustle serves its assets from the Node process itself; putting
  Cloudflare/Netlify/Vercel in front of `/css` and `/js` is a 30-minute change
  with a visible result.
- **Compression** — `compression()` middleware (gzip) or brotli at the edge.
  `style.css` is 715 lines; gzip typically cuts CSS/JS by 70–80%.

## 8.9 Real-time: polling vs SSE vs WebSockets

Hustle is pure request/response. If you add multi-device sync or live streaks
(add-on #9), know the ladder:

| Technique | Direction | Cost | Use when |
|---|---|---|---|
| Short polling | client pulls every N s | wasteful | simplest, low freq |
| Long polling | server holds the request open | ties up a connection | legacy fallback |
| **SSE** (`EventSource`) | server → client only | one HTTP conn, auto-reconnect, text only | notifications, live counters ← best fit here |
| **WebSocket** | full duplex | own protocol (`ws://`), needs its own auth + scaling story | chat, collaborative editing |
| WebRTC | peer-to-peer | complex | media |

Scaling caveat: WebSocket/SSE connections are **stateful**, so with multiple
instances you need a pub/sub backplane (Redis) so an event on instance A reaches
a client connected to instance B. That's the moment your "simple monolith" stops
being simple — a good example of how one feature can change your architecture.

## 8.10 Measuring it

- **Browser DevTools → Network**: look at the waterfall — DNS, connect, TLS,
  TTFB, content download, per request. TTFB isolates server time from network time.
- **Lighthouse / Core Web Vitals**: LCP (< 2.5 s), CLS, INP.
- `curl -w '@curl-format.txt' -o /dev/null -s https://...` prints
  `time_namelookup / time_connect / time_appconnect / time_starttransfer / time_total`.
  Beautiful for separating DNS vs TCP vs TLS vs server time.
- `ping` (RTT), `traceroute`/`mtr` (path + where latency appears),
  `ss -tan` (socket states), `tcpdump`/Wireshark (the actual bytes).

---
**Prev:** [07 — Security](07-security.md) · **Next:** [09 — Deployment & Ops](09-deployment-ops.md)
