# Formats and API

The one normative definition is `shared/edition.js`; this page describes it. `schema/edition.schema.json` is an informative JSON Schema.

## Signed edition

One edition = the news for one IST date, or the withdrawal of that date.

```json
{"format":"stocklens-news-edition","payload":{"action":"publish","audience":"getstocklens.in","document_sha256":"<64 hex>","edition_date":"2026-12-09","items":[{"category":"order-wins","position":1,"text":"..."}],"key_id":"k_<16 hex>","sequence":1765283400000,"signed_at":"2026-12-09T18:30:00+05:30"},"payload_sha256":"<64 hex>","signature":"<88 base64 chars>","version":1}
```

| Field | Rule |
|---|---|
| `format`, `version` | `stocklens-news-edition`, `1` |
| `payload.action` | `publish` or `withdraw` |
| `payload.audience` | `getstocklens.in` (an edition signed for anything else is refused) |
| `payload.edition_date` | a real IST date; no more than 1 day ahead; not older than the 30-day window |
| `payload.items` | publish: 1-200 items; withdraw: `[]` |
| item `category` | `order-wins`, `acquisitions`, `mergers-jvs`, `fundraising`, `management-changes`, `credit-ratings` |
| item `position` | 1, 2, 3 ... in document order |
| item `text` | the exact wording. 1-1000 code points. Refused: control characters, line/paragraph separators, bidirectional overrides and isolates, BOM, unpaired surrogates, leading or trailing spaces. Everything else (₹, %, Hindi, emoji, zero-width joiner) is kept byte-for-byte |
| `payload.document_sha256` | publish: SHA-256 of the source Word file (traceability); withdraw: `null` |
| `payload.key_id` | `k_` + first 16 hex digits of SHA-256(public key SPKI DER) |
| `payload.sequence` | positive safe integer, strictly greater than every sequence accepted before. The News Admin uses `max(last + 1, current time in ms)` |
| `payload.signed_at` | IST timestamp; must be at most 72 hours old and at most 10 minutes in the future when submitted |
| `payload_sha256` | SHA-256 (hex) of the UTF-8 canonical JSON of `payload` |
| `signature` | ECDSA P-256 with SHA-256 over the same bytes, 64-byte IEEE P1363 form, base64 |

**Canonical JSON** (identical to the News Admin's existing rule): object keys sorted by code unit, no whitespace, strings as `JSON.stringify` writes them, only safe integers (no fractions, no exponents). A submitted file must be *exactly* the canonical text of what it contains (one trailing line break is removed by the Sender before sending). This rejects duplicate keys and any second encoding of the same object. Maximum size: 64 KiB.

## Public feed - static files on `https://<pages-project>.pages.dev`

**Index `v1/feed.json`:**

```json
{"as_of":"2026-12-09","audience":"getstocklens.in","editions":[{"edition_date":"2026-12-09","path":"v1/editions/<payload_sha256>.json","payload_sha256":"<64 hex>","sequence":1765283400000}],"feed_version":7,"format":"stocklens-news-feed","generated_at":"2026-12-09T18:30:05+05:30","last_sequence":1765283400000,"version":1,"window_days":30}
```

- `editions`: one entry per active edition: dated from `as_of - 29 days` to `as_of + 1 day`, newest date first, at most one per date. Withdrawn dates are absent.
- **Edition files `v1/editions/<payload_sha256>.json`:** each holds the exact signed edition text. The name is fixed by its content.
- The index is not signed. A reader must check, for every entry: the edition file is the exact canonical text, a `publish`, signed by a pinned key, and its `payload_sha256`, `edition_date` and `sequence` match the entry. Anything that fails is ignored. `shared/edition.js` provides `checkFeed(indexText, readFile, trustedKeys)` for this; `tools/check-feed.mjs` runs it against a live site.
- `feed_version` increases on every change; `last_sequence` is the highest sequence the ledger has accepted.
- `_headers` sends `Access-Control-Allow-Origin: <ALLOWED_ORIGIN>` (default `https://getstocklens.in`) on `/v1/*`, plus `X-Content-Type-Options: nosniff`. Unknown paths answer 404 (`404.html` is in every deployment).

## Submit API - `https://stocklens-news-submit.<account-subdomain>.workers.dev`

### `POST /v1/editions`

Body: the signed edition, `Content-Type: application/json` (or `text/plain`) with `Content-Length`. Optional header `X-StockLens-Dry-Run: 1` verifies only. No credentials, cookies or tokens are used or accepted. CORS allows any origin (`*`): the Sender is a local file (origin `null`), the endpoint takes no credentials, and the signature, not the origin, decides what is accepted.

| HTTP | `status` / `code` | Meaning |
|---|---|---|
| 202 | `accepted` | stored; `published: true`, or `pending: true` if the Pages deployment will be retried |
| 200 | `already_accepted` | this exact edition was accepted before; nothing changed (resending is always safe). `superseded: true` if a later edition replaced or withdrew it |
| 200 | `verified` | dry run only; nothing stored |
| 400 | `invalid_structure`, `bad_length`, `empty`, `not_utf8` | not a valid edition |
| 403 | `invalid_signature` | not signed by a trusted key, or altered |
| 404 | `nothing_to_withdraw` | withdrawal for a date with nothing published |
| 405 / 404 | `method` / `not_found` | |
| 409 | `replay`, `conflict`, `duplicate` | older sequence; same sequence with different content; identical to what is published |
| 411 / 413 / 415 | `length_required` / `too_large` / `content_type` | |
| 422 | `invalid_time` | signed too long ago, clock ahead, or date outside the window |
| 429 | `rate_limited`, `quota`, `cooling_down`, `deploy_budget` | per-IP limit; 10 accepted per hour / 40 per day; 20 refused signed editions per hour; 450 Pages deployments per month |
| 503 | `not_configured`, `publishing_disabled`, `ledger_unavailable`, `rate_limiter_unavailable` | no trusted key or incomplete Pages settings; verify-only mode (`verified: true`); ledger rebuilding or unable to verify the live feed; rate limiter missing or failing (fail closed) |
| 500 | `internal` | outcome unknown: check status, then resend the same file |

### `GET /v1/status`

No news text. Fields: `configured`, `publishing_enabled`, `state` (`ready` / `recovering` / `unavailable` / `waiting_for_pages_settings`), `trusted_key_ids`, `feed_url`, `last_sequence`, `feed_version`, `published_version`, `pending`, `published_at`, `active_editions`, `last_error`, `warning`, `recovered_from_feed`, `deployments_this_month`, `deployment_budget_left`, `superseded_deployments_pending_deletion`. Rate limited to 30 per minute per IP (fails closed like submissions).
