# Architecture (Design C, free Cloudflare addresses)

No domain is bought and no paid plan is used. There are two free Cloudflare addresses, and they are kept separate:

| Purpose | Address | What runs there | Counts against |
|---|---|---|---|
| Submissions (owner only) | `https://stocklens-news-submit.<account-subdomain>.workers.dev` | the Worker + the ledger Durable Object | Workers Free: 100,000 requests/day |
| Public feed (visitors) | `https://<pages-project>.pages.dev/v1/feed.json` | **static files only** (no Pages Functions) | nothing - static Pages requests are free and unlimited |

```
 Owner's PC (offline)                         Cloudflare - dedicated free account
 ┌──────────────────────────┐  HTTPS POST   ┌─────────────────────────────────────────────┐
 │ News Admin (Phase 2)     │  one signed   │ Worker  stocklens-news-submit.<sub>.workers.dev
 │  Word file -> preview    │  edition      │  64 KiB cap, type/UTF-8 checks, per-IP      │
 │  encrypted vault +       │ ────────────► │  limiter (fails closed), signature check    │
 │  non-extractable key     │  (no token,   │  against PINNED public keys                 │
 │        │ signed .json    │   no cookie)  │        │ only verified editions             │
 │        ▼                 │               │        ▼                                    │
 │ Sender page (this repo)  │               │ Durable Object "Ledger" (SQLite, single)    │
 │  verifies locally first  │               │  atomic replay/conflict/duplicate checks,   │
 └──────────────────────────┘               │  quotas, corrections, withdrawals           │
                                            │        │ Pages Direct Upload API            │
                                            │        │ (Worker secret CF_PAGES_TOKEN)     │
                                            │        ▼                                    │        GET, static,
                                            │ Pages project  <project>.pages.dev  ────────┼──────► free; never runs
                                            │  v1/feed.json, v1/editions/<sha>.json,      │        the Worker
                                            │  404.html, _headers (CORS: getstocklens.in) │
                                            └─────────────────────────────────────────────┘   GetStockLens #news
                                                                                              (Phase 2) verifies every
                                                                                              edition's signature again
```

- **The PC holds no publishing credential.** Only the signing key, inside the existing encrypted News Admin vault, as a non-extractable WebCrypto key.
- **Reads never touch the Worker.** A flood of visitors (or an attacker hammering the feed) cannot use up the Worker's daily allowance, and an attacker hammering the Worker cannot take the feed down.
- **The only Cloudflare credential at runtime is the Worker secret `CF_PAGES_TOKEN`** (Pages: Edit), which the owner sets once in the dashboard. It never appears in GitHub or in this repository. Because a Pages token covers every Pages project in its account, the whole system lives in a **dedicated** Cloudflare account that contains nothing else.
- **Nothing in GitHub can publish news.** The public `stocklens-news` repository holds code and docs; the deploy workflow is manual, approval-gated and only deploys Worker code.

## The feed on Pages

| File | Content | Changes |
|---|---|---|
| `v1/feed.json` | index: `as_of`, `last_sequence`, `feed_version`, and one entry per active edition `{edition_date, path, payload_sha256, sequence}`, newest first | every publish |
| `v1/editions/<payload_sha256>.json` | the exact signed edition text | never (a new edition gets a new name) |
| `404.html` | "Not found" | never; makes unknown paths real 404s |
| `_headers` | `Access-Control-Allow-Origin: https://getstocklens.in` on `/v1/*`; `nosniff`; `noindex` | when `ALLOWED_ORIGIN` changes |

Splitting the feed into an index and per-edition files keeps each publish small (only new files are uploaded; Pages de-duplicates by content hash) and keeps the CPU cost per publish well under the free 10 ms.

## Life of a submission

1. The Sender page verifies the file locally and shows every item as plain text; Send is enabled only after the confirmation box is ticked.
2. The Worker refuses anything that is not `POST /v1/editions`, over 64 KiB, without `Content-Length`, of the wrong type, or not UTF-8. It applies the per-IP limiter, **refusing if the limiter is missing or failing**. Then it verifies structure, signature and time. (`X-StockLens-Dry-Run: 1` stops here.)
3. **Ledger, phase A - one synchronous SQLite transaction:** re-verifies; quotas, cool-down and the monthly deployment budget; same sequence + same content → `already_accepted`; same sequence + different content → `conflict`; sequence not above the last one or below `MIN_SEQUENCE` → `replay`; identical to the date's current edition → `duplicate`; then stores or removes the date's edition, logs it, raises `last_sequence` and `feed_version`.
4. **Phase B - publish (serialised):** builds the complete file set and creates a new **production** deployment through the Pages Direct Upload API (upload token → check which files are missing → upload them → register hashes → create deployment). If the project's live deployment is not the one the ledger made last, a warning is recorded (someone changed it outside the ledger) and it is replaced. On any failure the previous deployment stays live; the edition is accepted but `pending`, and an alarm retries after 1, 5, 15 and 60 minutes, then hourly.
5. After a successful publish, superseded deployments are **deleted** so that withdrawn or corrected text is not left reachable at an old deployment address. A failed deletion is retried by the alarm and shown in status.

## Corrections, withdrawals, 30-day snapshot

- **Correction:** sign a new edition for the same date. Its higher sequence replaces that date entirely. Resending the old one returns `already_accepted, superseded: true` and does not bring it back.
- **Withdrawal:** sign a `withdraw` for the date. It disappears from the next deployment, and the deployment that contained it is deleted.
- **Snapshot:** every deployment holds the full current state - all published editions dated within the last 30 IST days (today included), plus at most one day ahead. An alarm at 00:05 IST rebuilds daily, so editions leave the window on days with no news; it deploys only if what visitors see has changed.

## Failure behaviour (the previous valid feed is always preserved)

| Failure | Result |
|---|---|
| bad file, bad signature, wrong time, too big, rate limited, limiter unavailable | refused before the ledger; nothing changes |
| ledger refusal (replay, conflict, duplicate, quotas, deployment budget) | transaction not applied; nothing changes |
| Pages API failure (token, upload, deploy) | accepted but `pending`; previous deployment stays live; automatic retries |
| old deployment cannot be deleted | warning in status; retried every 15 minutes |
| ledger storage lost | rebuilt from the live `pages.dev` feed after verifying every edition's signature, a few per invocation; submissions refused until complete; only a real HTTP 404 means "no feed yet" |
| Worker over a Cloudflare limit | that request fails; stored state and the live feed are untouched |
| bad Worker deploy | the feed is unaffected (visitors never run the Worker); roll back with `wrangler rollback` |

## Repository layout

| Path | Purpose |
|---|---|
| `shared/edition.js` | the edition and feed formats, checks, signing, feed building and reader-side checking (no dependencies) |
| `shared/blake3.js` | BLAKE3 + the Pages asset hash (pure JS; checked against the library Wrangler uses) |
| `worker/src/index.js` | HTTP front: limits, verification, routing |
| `worker/src/ledger.js` | the Durable Object: atomic ledger, publishing, alarms, recovery, status |
| `worker/src/pages.js` | Pages Direct Upload client |
| `worker/src/config.js` | configuration checks and limits |
| `worker/wrangler.toml` | inert configuration (no keys, publishing off, Pages settings empty) |
| `sender/` | the Sender page and its builder; `StockLensNewsSender.html` is the unconfigured default build |
| `tools/` | deploy-config renderer, live-feed checker, benchmark; test-only fake Cloudflare server and test-edition generator |
| `tests/`, `worker/test/` | Node tests, Worker tests in workerd, end-to-end browser test |
