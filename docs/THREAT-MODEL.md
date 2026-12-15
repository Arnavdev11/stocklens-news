# Threat model

**Asset:** what appears as GetStockLens corporate news. **Goal:** only editions approved and signed by the owner's News Admin ever reach visitors, unchanged, and a failure never removes or corrupts the news already live.

## Using free Cloudflare addresses (`workers.dev`, `pages.dev`) - what changes

| Aspect | Effect | How the design handles it |
|---|---|---|
| No zone of our own | WAF custom and rate-limiting rules, Bot Fight Mode and other zone security settings cannot be applied to `workers.dev` (assumption; WAF is configured per zone) | per-IP Worker limiter that fails closed; strict per-hour/day quotas in the Durable Object; 64 KiB cap before reading; badly signed requests never reach storage |
| The address is public and guessable | anyone can find and call the submit endpoint | nothing secret is behind it: only editions signed by the pinned key are accepted, and replays are refused atomically |
| Shared daily allowance | an attacker can spend the 100,000 Worker requests/day | publishing waits until 00:00 UTC; the **feed is unaffected** because visitors read static Pages files that never run the Worker |
| Per-version preview URLs | would expose extra addresses | `preview_urls = false` (enforced by tests and the deploy renderer) |
| Cloudflare network protections | the platform's DDoS protection still applies to `workers.dev` and `pages.dev` (assumption: platform-wide) | - |
| Branding | the feed address is `<name>.pages.dev`, not a GetStockLens address | readers trust signatures, not the address |
| Cloudflare Access | can protect a `workers.dev` address, but would need a login on the PC | not used: the PC holds no credential by design |

## Threats

| Threat | Defence | Residual risk |
|---|---|---|
| Forged or altered news sent to the endpoint | valid ECDSA P-256 signature from a pinned key required; exact canonical text; checked in the Worker and again in the ledger | none without the signing key |
| Replay of an old signed edition (e.g. to undo a correction or withdrawal) | strictly increasing sequence enforced in one Durable Object transaction; `MIN_SEQUENCE` floor after resets; editions must be submitted within 72 hours of signing | none |
| Racing submissions | single Durable Object, synchronous SQLite transaction; tested with 50 concurrent submissions | none |
| Rate limiter outage used to flood | the Worker refuses all requests if the limiter binding is missing or errors | availability loss only |
| Leak of the Pages token (Worker secret) | stored only as a Worker secret; dedicated account so it reaches only this project | an attacker could deploy arbitrary files to `pages.dev`; readers still reject any edition not signed by the pinned key, so the worst case is **no news shown**, not false news. The ledger detects and replaces outside deployments at the next publish |
| Old deployment addresses keep withdrawn text | each superseded deployment is deleted after a successful publish; failures retried and shown in status | until a deletion succeeds, the old text (still genuinely signed) is reachable at its deployment-specific address, not at the main feed address |
| PC malware | the PC holds no publishing credential, only a non-extractable key inside the encrypted vault | malware running while the vault is unlocked could ask the Admin to sign; keep it locked; rotate the key if compromised |
| Stolen Sender page | holds only the submit address and public keys | none |
| Cloudflare account takeover | dedicated account, 2FA, scoped tokens with expiry | could deploy another Worker or replace the feed, but cannot forge signatures; verifying readers show no news rather than false news |
| Malicious change in the public repository | `main` protected; required tests; deploy is manual, approval-gated, `main` only; actions pinned to SHAs; read-only workflow tokens | the owner reviews every merge |
| Script injection through news text | text rules refuse control and bidirectional characters; the Sender (and the Phase 2 page) render with `textContent` only; strict CSP | none known |
| Private data exposure | code and docs only in the repository (enforced by tests and `.gitignore`); status has no news text | none |
| Mistaken publication | preview, confirmation box, dry-run, corrections and withdrawals | correctable human error |

## Trust boundaries

1. Owner's PC (News Admin + vault) - signs.
2. Sender page - transport helper; verifies locally for convenience only.
3. Worker (`workers.dev`) - limits and first verification; stateless.
4. Ledger Durable Object - the authority for ordering and acceptance; re-verifies everything; the only holder of the Pages token.
5. Pages (`pages.dev`) - public, read-only distribution of signed data.
6. Readers - verify every edition's signature against pinned public keys and trust nothing else.
