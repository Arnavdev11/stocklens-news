# Architecture (Design C)

```
 Owner's PC (offline)                       Cloudflare (dedicated account)                          Visitors
 ┌──────────────────────────┐   HTTPS POST  ┌───────────────────────────────────────────┐
 │ News Admin (Phase 2)     │   one signed  │ WAF rate-limit rule (zone)                │
 │  Word file -> preview    │   edition     │        │                                  │
 │  encrypted vault         │ ───────────►  │ Worker  submit.<newsdomain>/v1/*          │
 │  non-extractable P-256   │  (no token,   │  size/type/UTF-8 limits, per-IP limiter,  │
 │  signing key             │   no cookie)  │  verify signature against PINNED keys     │
 │        │ signed .json    │               │        │ only verified editions           │
 │        ▼                 │               │        ▼                                  │
 │ Sender page (this repo)  │               │ Durable Object "Ledger" (SQLite, single)  │
 │  verifies locally first  │               │  atomic: replay/conflict/duplicate checks,│
 └──────────────────────────┘               │  quotas, circuit breaker, edition store   │
                                            │        │ conditional put (ETag)           │
                                            │        ▼                                  │      GET (CDN cache,
                                            │ R2 bucket  v1/feed.json  ─────────────────┼────► 60 s) - never runs
                                            │  custom domain feed.<newsdomain>, CORS    │      the Worker
                                            └───────────────────────────────────────────┘
                                                                                         GetStockLens #news page
                                                                                         (Phase 2) verifies every
                                                                                         edition's signature again
```

- **The PC holds no publishing credential.** It holds only the signing key (inside the existing encrypted News Admin vault, as a non-extractable WebCrypto key). A signed edition is useless to an attacker who changes it, and replaying it is refused.
- **Uploads and reads are separate.** Visitors read `feed.<newsdomain>/v1/feed.json` straight from R2 through Cloudflare's cache; the Worker only handles submissions and status checks, so visitor traffic does not use the Worker's daily request allowance.
- **Nothing in GitHub can publish.** The public `stocklens-news` repository holds code and documentation only; the deploy workflow is manual, approval-gated, and only deploys code.

## Life of a submission

1. The Sender page verifies the file locally (structure, signature against the trusted keys built into the page, time) and shows the items as plain text. Send stays disabled until the owner ticks the confirmation box.
2. The Worker refuses anything not `POST /v1/editions`, over 64 KiB, without `Content-Length`, of the wrong type, or not UTF-8; applies the per-IP limiter; then verifies structure, signature and time. Only a verified edition reaches the ledger. (`X-StockLens-Dry-Run: 1` stops here.)
3. **Ledger, phase A - one synchronous SQLite transaction**, so two submissions can never both pass: re-verifies the edition; checks quotas and the cool-down; same sequence and same content → `already_accepted`; same sequence and different content → `conflict`; sequence not above the last accepted one or below `MIN_SEQUENCE` → `replay`; identical to the date's current edition → `duplicate`; then stores (or removes) the date's edition, logs the sequence, raises `last_sequence` and `feed_version`.
4. **Phase B - publish.** Builds the 30-day snapshot from the committed state and writes it to R2 with `onlyIf: { etagMatches: <the ETag the ledger last wrote> }`. Publishes are serialised. If the write fails, R2 still holds the previous valid feed; the job stays pending and an alarm retries after 1, 5, 15 and 60 minutes, then hourly. If the object was changed outside the ledger, a warning is recorded and the ledger's state is written over it (still conditionally).

## Corrections, withdrawals, 30-day snapshot

- **Correction:** sign a new edition for the same date. Its higher sequence replaces that date's items entirely (it is not merged). The old edition stays in the ledger's log; resending it gives `already_accepted, superseded: true` and does not bring it back.
- **Withdrawal:** sign a `withdraw` action for the date. The date disappears from the feed at the next publish. A later publish for the same date (higher sequence) can restore it.
- **Snapshot:** `feed.json` always contains the full current state: every published edition dated within the last 30 IST days (today included) plus at most one day ahead. Every publish rewrites the whole object, so a reader never needs history. An alarm at 00:05 IST rebuilds the feed each day, so editions leave the window even when no news is sent; it rewrites the object only if what visitors would see has changed.
- **Duplicates inside a Word document** are consolidated before signing by the News Admin (Phase 2); the ledger refuses a resubmission that is identical to the current edition.

## Failure behaviour (the previous valid feed is always preserved)

| Failure | Result |
|---|---|
| bad file, bad signature, wrong time, too big, rate limited | refused before the ledger; nothing changes |
| ledger refuses (replay, conflict, duplicate, quota) | transaction not applied; nothing changes |
| R2 write fails | accepted but `pending`; previous `feed.json` stays live; automatic retries |
| ledger storage lost | rebuilt from the live `feed.json` after verifying every signature, 2 editions per invocation; submissions refused until complete; if the feed does not verify, refused until the owner acts (docs/RECOVERY.md) |
| Worker exceeds a Cloudflare limit | the request fails; the stored state and the live feed are untouched |
| deploy of a bad Worker version | the feed is unaffected (visitors never run the Worker); roll back with `wrangler rollback` |

## Repository layout

| Path | Purpose |
|---|---|
| `shared/edition.js` | the one definition of the edition and feed formats, checks, signing and feed building (no dependencies) |
| `worker/src/index.js` | HTTP front: limits, verification, routing |
| `worker/src/ledger.js` | the Durable Object: atomic ledger, publishing, alarms, recovery, status |
| `worker/src/config.js` | configuration parsing and limits |
| `worker/wrangler.toml` | inert configuration (no keys, publishing off, no routes) |
| `sender/` | the Sender page source and its builder; `StockLensNewsSender.html` is the unconfigured default build |
| `tools/` | deploy-config renderer, test-edition generator (test only), benchmark |
| `tests/`, `worker/test/` | Node tests, Worker tests in workerd, end-to-end browser test |
