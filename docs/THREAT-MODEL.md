# Threat model

**Asset:** what appears as GetStockLens corporate news. **Goal:** only editions approved and signed by the owner's News Admin ever reach visitors, unchanged, and a failure never removes or corrupts the news already live.

| Threat | Defence | Residual risk |
|---|---|---|
| Someone sends forged or altered news to the submit endpoint | Every edition must carry a valid ECDSA P-256 signature from a key pinned in the Worker's configuration; the exact canonical text is required; checked in the Worker and again in the ledger | none without the signing key |
| Replay of an old signed edition (e.g. to undo a correction or withdrawal) | Strictly increasing sequence enforced atomically inside one Durable Object transaction; `MIN_SEQUENCE` floor after resets; signatures expire for submission after 72 hours | none |
| Two submissions racing for the same sequence | Single Durable Object, synchronous SQLite transaction; tested with 50 concurrent submissions (exactly one accepted) | none |
| PC malware | The PC holds no publishing credential, only a non-extractable key inside the encrypted vault. Malware running while the vault is unlocked could ask the Admin to sign | the owner's PC remains the root of trust; keep the vault locked when not in use; rotate the key if compromised (RECOVERY.md) |
| Stolen Sender page | It contains only the submit address and public keys; it cannot sign | none |
| Flooding / cost abuse | WAF rule (10 per 10 s per IP), Worker limiter (5 per minute per IP), 64 KiB cap before reading, ledger quotas and cool-down, invalid signatures never reach the ledger, Free plan has no overage billing for Workers | an attacker can exhaust the day's 100,000 Worker requests; publishing is delayed to the next UTC day, visitors still see the current feed |
| Tampering with `feed.json` in R2 | Only the Worker binding writes; no R2 tokens exist; conditional writes detect outside changes and record a warning; every reader verifies each edition's signature | someone with Cloudflare account access could delete or replace the object: readers reject unsigned content, but could see no news |
| Cloudflare account takeover | Dedicated account with 2FA; deploy token scoped to Workers Scripts and Routes, with an expiry | an attacker could deploy a different Worker, but still cannot forge signed editions; the Phase 2 page verifies signatures itself |
| Malicious change in the public repository | `main` protected by ruleset and required tests; deploy is manual, approval-gated and runs only from `main`; actions pinned to commit SHAs; no write permissions in workflows | the owner must review every merge |
| Stolen GitHub account | Can at most deploy code (after approving their own environment gate) using the Cloudflare token; cannot sign news | as above: no forged news reaches a verifying reader |
| Script injection through news text | Text rules refuse control and bidirectional characters; the Sender (and the Phase 2 page) render with `textContent` only; strict CSP (`default-src 'none'`, hash-pinned script, `connect-src` = submit address) | none known |
| Private data exposure | The repository holds code and docs only; the vault, private key and real editions never enter it (tests and `.gitignore` guard this); status output has no news text | none |
| Mistaken publication | Preview of every item before sending; confirmation box; dry-run mode; correction and withdrawal flows | human error remains possible and is correctable |

## Trust boundaries

1. Owner's PC (News Admin + vault) - signs.
2. Sender page - untrusted transport helper; verifies locally for convenience only.
3. Worker - first verification and limits; stateless.
4. Ledger Durable Object - the security boundary for ordering and acceptance; re-verifies everything.
5. R2 + CDN - public, read-only distribution of signed data.
6. Readers - verify every signature again; trust only pinned public keys.
