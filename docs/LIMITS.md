# Cloudflare Free plan limits and what happens when one is reached

Figures are Cloudflare's published Free-plan limits as checked in December 2026; they can change, so check the linked pages before deploying. Workers and Durable Objects on the Free plan stop working past a limit (they are never billed); R2 has a free allowance and bills usage above it.

| Product | Free limit | This system's use | If the limit is reached |
|---|---|---|---|
| Workers requests | 100,000 / day (resets 00:00 UTC) | 1 per submission or status check. Visitors never call the Worker | further requests that day fail with Cloudflare error 1027; nothing is stored or changed; the live feed keeps being served from R2 |
| Workers CPU | 10 ms per invocation | verify one edition: about 0.6 ms typical, 2.4 ms for the largest allowed (64 KiB) edition (`npm run bench`) | that request fails (error 1102); nothing changed |
| Durable Objects | SQLite-backed objects only; 100,000 requests/day, 13,000 GB-s duration/day, 5 million rows read/day, 100,000 rows written/day, 5 GB storage | about 2-3 requests and about 10-15 rows written per submission; 1 alarm a day; storage well under 10 MB | operations of that type fail with an error until the daily reset; the ledger's transaction is all-or-nothing, so a failed submission leaves no partial state; the live feed is untouched |
| Durable Object CPU | Durable Objects follow the Workers plan's per-invocation CPU limit; this design assumes 10 ms | ledger publish: build the 30-day feed 0.4 ms typical / 1.7 ms worst case; recovery: 2 editions per invocation, 1.2 ms typical / 4 ms worst case | that invocation fails; committed state is unaffected; publish and recovery retry by alarm |
| R2 storage | 10 GB-month free | one object, typically 0.3 MB, at most about 2 MB | R2 is not cut off: use beyond the free allowance is billed at R2 rates (this system cannot get near it); set a billing alert |
| R2 Class A (writes) | 1 million / month free | 1-2 per accepted edition, at most 1 per day for expiry, plus retries | as above: billed beyond the allowance, not refused. A failed write for any reason leaves the previous feed live and is retried |
| R2 Class B (reads) | 10 million / month free | reads that miss the CDN cache (cached 60 s per Cloudflare location) plus ledger recovery reads | as above. Repeated reads are served from Cloudflare's cache, which is what keeps this low |
| R2 egress | free | | |
| `r2.dev` public URL | rate-limited, for development only | not used | |
| WAF rate limiting | 1 rule; 10-second counting period; 10-second block | one rule on `submit.<newsdomain>/v1/*` | the second limit layer (Worker limiter, ledger quotas) still applies |
| Workers rate-limit binding | per Cloudflare location; period 10 or 60 s | 5 submissions / 60 s and 30 status checks / 60 s per IP | `429 rate_limited` |
| Worker size | 3 MB compressed on Free | about 39 KiB (11 KiB gzipped) | deploy is refused; the running version stays |

## Ledger quotas (this system's own)

- At most 10 accepted editions per IST hour and 40 per IST day (normal use is one or two a day).
- After 20 correctly signed but refused editions (replays, conflicts, duplicates) in an hour, the ledger refuses everything until the next hour ("cooling_down"). Editions with bad signatures are refused by the Worker before reaching the ledger and do not use ledger rows.
- Bodies over 64 KiB are refused before they are read; a body that lies about its length is cut off at 64 KiB.

## Budget estimate for normal use

One Word document a day, occasional corrections: under 10 Worker requests, under 20 Durable Object requests, under 200 rows written and under 5 R2 writes per day. Visitor reads of the feed are served from Cloudflare's cache and R2, not by the Worker.

## Sources

- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- Durable Objects pricing (Free plan behaviour): https://developers.cloudflare.com/durable-objects/platform/pricing/
- R2 pricing: https://developers.cloudflare.com/r2/pricing/
- R2 public buckets and custom domains: https://developers.cloudflare.com/r2/buckets/public-buckets/
- WAF rate limiting rules: https://developers.cloudflare.com/waf/rate-limiting-rules/
- Workers rate limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
