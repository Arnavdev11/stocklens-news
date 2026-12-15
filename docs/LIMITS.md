# Cloudflare Free plan: limits, permissions, and what happens at a limit

Everything here runs on Cloudflare's **Free** plan with no domain: the Worker on its free `workers.dev` address and the feed on a free `pages.dev` Pages project. Workers, Durable Objects and Pages on the Free plan never bill; past a limit they stop working (no payment method is needed for anything in this design).

Each row says whether it is **verified** (Cloudflare documentation, checked December 2026, sources at the end) or an **assumption** (not stated in the documentation; how this design copes, and how to confirm it on the first verify-only deploy). Limits can change; recheck the sources before deploying.

## Request and CPU limits

| Item | Free limit | Status | This system's use | If the limit is reached |
|---|---|---|---|---|
| Workers requests | 100,000 / day, reset 00:00 UTC | verified [1][2] | 1 per submission or status check; visitors never call the Worker | requests fail with error 1027 for the rest of the UTC day; nothing stored changes; the public feed keeps being served by Pages |
| Pages static requests | free and unlimited | verified [5] | every visitor read of the feed | - |
| Pages Functions | count towards the Workers 100,000/day | verified [5][6] | **none** - the feed is plain static files, deliberately without Functions | - |
| Workers CPU | 10 ms per invocation | verified [1] | verify one edition 0.7 ms typical / 2.3 ms largest (`npm run bench`) | that request fails (error 1102); nothing changed |
| Durable Object CPU | Durable Objects "follow the Workers plan"; the DO limits table says 30 s per request | verified, but **ambiguous** [3] | designed to fit 10 ms: accept + asset hash ≤ 3.5 ms worst case; publish (index + hash) 0.2 ms; recovery step ≤ about 5 ms | that invocation fails; committed state is unaffected; publish and recovery retry by alarm |
| Subrequests | 50 per invocation | verified [1] | publish ≤ 12 (project read, upload token, check, upload, upsert, deploy, ≤ 5 deletions); recovery step ≤ 5 | that publish fails and is retried; previous deployment stays live |
| Durable Objects | SQLite-backed only; 100,000 requests/day; 13,000 GB-s/day; 5 million rows read/day; 100,000 rows written/day; 5 GB storage | verified [3][4] | about 2-3 requests and 10-20 rows written per submission; a few alarms a day; storage well under 10 MB | operations of that type fail until the daily reset; a submission's transaction is all-or-nothing; the live feed is untouched |
| Workers rate-limit binding | periods 10 or 60 s; **approximate** and counted **per Cloudflare location** | verified [7] | 5 submissions / 60 s and 30 status checks / 60 s per IP. The strict limits are the ledger's quotas (below) | `429 rate_limited`. If the binding is missing or errors, requests are **refused** (`503 rate_limiter_unavailable`) |
| WAF rate-limiting rules | belong to a zone (a domain) | **assumption**: not available for `workers.dev`, which has no zone of yours [8] | not used | the Worker limiter and the ledger quotas are the limits |

## Pages limits

| Item | Free limit | Status | This system's use | If the limit is reached |
|---|---|---|---|---|
| Builds / deployments | 500 builds per month | verified [9]; whether Direct Upload deployments count is **not stated** - **assumption: they count** | 1 deployment per accepted edition + at most 1 per day for expiry: normally under 100 a month. The ledger stops at **450** a month | at 450 the ledger refuses new editions (`deploy_budget`) and keeps the current feed until the next month; status shows the count |
| Files per site | 20,000 | verified [9] | at most 33 (index, 404 page, ≤ 31 editions) | - |
| File size | 25 MiB | verified [9] | edition ≤ 64 KiB, index ≤ 256 KiB | - |
| Projects per account | 100 | verified [9] | 1 | - |
| `_headers` | 100 rules, 2,000 characters per line | verified [9] | 2 rules | - |
| Old deployments | kept 30 days, or longer if among the 100 most recent; a deleted deployment stops working at its own URL | verified [9] | the ledger deletes each superseded deployment after a successful publish | if a deletion fails, status warns and the alarm retries; until then an old deployment address still serves old (signed) files |

## API and token facts

| Item | Status | Notes |
|---|---|---|
| Create deployment `POST /accounts/{id}/pages/projects/{name}/deployments` (multipart, `manifest`, `_headers`; no `branch` = production branch) | verified [10] | token permission "Pages Write" |
| Delete deployment endpoint | verified that it exists [11] | `?force=true` parameter taken from Wrangler's source |
| Upload-token, `/pages/assets/check-missing`, `/pages/assets/upload`, `/pages/assets/upsert-hashes` | partly documented (the API reference lists "Upload asset" and an upload-token section [12]); request shapes and the asset hash rule `blake3(base64(content) + extension)[0:32]` are taken from **Wrangler 4.173.1's own deploy code** | **assumption**: stable because Wrangler depends on it. Confirmed by the owner's first publish; any change makes publishing fail safely (pending, old feed stays) |
| Pages token scope | verified earlier in this project: a Pages token is account-wide and cannot be limited to one project | mitigated by a **dedicated Cloudflare account** that holds only this Worker and this Pages project |
| Deploy token for a `workers.dev` Worker | **assumption**: "Workers Scripts: Edit" (account) is enough; Wrangler may also ask for "Account Settings: Read" | confirmed on the first verify-only deploy; add only what the error names |
| `pages.dev` name | **assumption**: names are global; if taken, Cloudflare picks a different subdomain | the real address goes into `NEWS_FEED_URL` |
| Pages without `404.html` answers unknown paths with the home page (200) | **assumption** (known Pages behaviour) | every deployment includes `404.html`; and the ledger treats only a real 404 as "no feed", anything else is refused |
| CORS via `_headers` | **assumption** until checked | after the first publish run `node tools/check-feed.mjs <feed> keys.json --origin https://getstocklens.in`; it prints the header |

## Ledger quotas (this system's own, strict, in the Durable Object)

- At most 10 accepted editions per IST hour and 40 per IST day (normal use is one or two a day).
- After 20 correctly signed but refused editions in an hour, the ledger refuses everything for the rest of the hour (`cooling_down`). Badly signed editions are refused by the Worker before the ledger and use no ledger rows.
- At most 450 Pages deployments per calendar month (UTC).
- Bodies over 64 KiB are refused before they are read; a body that lies about its length is cut off at 64 KiB.

## Sources

1. Workers limits - https://developers.cloudflare.com/workers/platform/limits/
2. Workers pricing - https://developers.cloudflare.com/workers/platform/pricing/
3. Durable Objects limits - https://developers.cloudflare.com/durable-objects/platform/limits/
4. Durable Objects pricing - https://developers.cloudflare.com/durable-objects/platform/pricing/
5. Pages Functions pricing (static requests free and unlimited) - https://developers.cloudflare.com/pages/functions/pricing/
6. Pages limits, Functions section - https://developers.cloudflare.com/pages/platform/limits/
7. Workers rate-limiting binding - https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
8. WAF (configured per zone) - https://developers.cloudflare.com/waf/
9. Pages limits - https://developers.cloudflare.com/pages/platform/limits/
10. Create a Pages deployment - https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/create/
11. Delete a Pages deployment - https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/delete/
12. Pages assets API - https://developers.cloudflare.com/api/resources/pages/subresources/assets/
