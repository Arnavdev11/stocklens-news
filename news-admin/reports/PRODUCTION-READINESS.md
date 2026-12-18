# Production Readiness Report - StockLens News (2026-12-18)

**Overall: BLOCKED.** No step of this audit deployed, published, enabled the display gate, changed a secret or variable,
created or opened a production vault, or pushed to `main`. Windows was **not** tested (SKIPPED).

## Verdicts

| Area | Verdict | Notes |
|---|---|---|
| Phase 1 deploy check (`tools/render-wrangler.mjs`) | FAIL -> fixed on a branch | Leaked up to 10 characters of a mis-pasted `NEWS_TRUSTED_KEYS` into the public log; accepted known test keys. Fixed, tested. |
| Deploy workflow (`deploy-worker.yml`) | PASS | Manual, `main` only, `cloudflare-production` environment, token only in the wrangler step, read-only permissions, SHA-pinned actions, no artifacts. Failed closed on the account ID, as it should. |
| News Admin vault and keys | PASS (Linux) | New vault = new random P-256 key, wrapped by AES-256-GCM under PBKDF2-SHA256 (600k); unlocked key is non-extractable; export holds only `{key_id, public_key}`. |
| Test keys accepted as production keys | FAIL -> fixed on branches | Now refused by the deploy check, by the website trust check, and marked TEST in News Admin. |
| Secrets in logs / artifacts / repository | PASS after fixes | Scans extended (PKCS#8 P-256, token values, vault/trusted-keys/config files, key-id allow-list). |
| Electron hardening (12c8838) | PASS (Linux) | Sandbox, contextIsolation, 29-channel validated IPC, network blocked, fuses, no auto-update, forbidden switches refused. |
| Windows build | BLOCKED | Unsigned; not tested on Windows; the previous build did not open in the test account. |
| Source availability | BLOCKED | News Admin branches exist only in this workspace; push to `Arnavdev11/stocklens-news` was refused (no GitHub App access). |
| Production vault / `NEWS_TRUSTED_KEYS` | BLOCKED | No genuine production vault exists (correct); the variable holds the account ID. |
| Worker deployment / website display | NOT STARTED (by rule) | Display gate stays `false`; no trust file on the website. |

## Remaining security blockers

1. A verified Windows build: signed (or explicitly accepted as unsigned), built from a pushed, reviewed commit, and passed
   `WINDOWS-SMOKE-TEST.md` + `ISOLATED-SIGNING-TEST.md` on Windows in an isolated environment.
2. The branches below must reach GitHub and be reviewed; `fix/trusted-keys-validation` must be merged to `main` of
   `stocklens-news` (by the owner) before the next deploy, so the deploy check that refuses test keys is the one that runs.
3. A genuine production vault created by the owner (`docs/PRODUCTION-VAULT.md`) and `NEWS_TRUSTED_KEYS` set from its export.
4. Separately approved later: Worker deploy, website `news_feed_trust.json`, display gate.

Known accepted limitations (unchanged): see `docs/LIMITATIONS.md` (a compromised Windows account can capture the password
while the vault is open; the feed index is unsigned but each edition is verified; the one flaky Phase 1 Worker test).

## Changes

| Repository / branch | Commit | Content |
|---|---|---|
| stocklens-news `fix/trusted-keys-validation` (from 08daaa6 = remote `main` tree) | cd8ae5d | deploy check: no value echo, account-ID hint, test-key refusal; wider secret scan |
| stocklens-news `fix/production-readiness` (from 12c8838) | 7129670 | same Phase 1 change |
| | d97f08e | News Admin TEST-vault marking, production-vault tests, rehearsal/docs |
| | (this commit) | `docs/PRODUCTION-VAULT.md`, `docs/WINDOWS-SIGNING.md`, this report |
| stock `fix/news-feed-refuse-test-keys` (from `main` c5e2699, pushed) | a373736 | website trust check refuses known test keys |

## Tests (Linux)

- News Admin `scripts/test-all.sh`: Node 79/79, Electron UI 10/10, network PASS, packaged PASS, Phase 1 compatibility PASS,
  Phase 1 21/21, Worker 29/29. Isolated-test rehearsal (real app + Sender, TEST kit): PASS.
- `fix/trusted-keys-validation` alone: Phase 1 21/21, Worker 29/29.
- Website `fix/news-feed-refuse-test-keys`: Python 2381 tests OK (2 skipped, as on `main`), `test_news_feed` 32/32,
  all JS test files pass.
- Windows: SKIPPED (not performed).
