# StockLens News Admin (Phase 2) - offline desktop app

An offline Windows desktop program (Electron, portable `.exe`, no administrator rights). The owner uses it to:

1. **Import** the daily category-wise Word document, a spreadsheet, pasted lines or typed items.
2. **Review** each item: wording, category, optional company / NSE symbol / source, rights status, and duplicate checks.
3. **Sign** one Phase 1 edition per action (publish, correction, withdrawal) with the signing key held in the encrypted vault.
4. **Save** the signed file, which the owner sends with the Phase 1 Sender page.

The app has no network access of any kind, and Phase 1 is used unchanged.

## Decisions applied

| Decision | Implementation |
|---|---|
| Electron portable `.exe`, offline, no admin, no local server or listener | `scripts/build-win.mjs` (portable x64, `asInvoker`); network blocked at the session and checked at OS level; no listener (docs/SECURITY.md) |
| `package.json` generated at build time; Phase 1 guards and workflows untouched | `scripts/make-package.mjs` writes it into a staging folder **outside** the repository (`../stocklens-news-admin-build`) |
| document_sha256: single DOCX = file hash; mixed = canonical list | `app/core/sources.mjs`; exact algorithm and test vectors in docs/ALGORITHMS.md |
| Five rights statuses; `needs-check` and `not-cleared` block approval and signing; public-filing ≠ permission; licensed needs evidence | `app/core/rights.mjs`; re-checked at signing |
| Only the six Phase 1 categories; Expansion / Capex and Other news held back, never misclassified | `app/core/categories.mjs`, all importers |
| No company-name extraction: headlines and news text kept exactly as received | no extraction code exists (a static test checks this) |
| The batch category overrides a spreadsheet's Category column, with a note when they differ | `app/core/sheet.mjs` |
| Company name, NSE symbol and source reference optional; they never block saving, approval or signing | `app/core/store.mjs` (no format rules; kept as entered) |
| Duplicate detection, encrypted vault, offline operation, Phase 1 compatibility | `dedupe.mjs`, `vault.mjs`, `main.mjs`, `scripts/test-phase1-compat.mjs` |
| Nothing outside `news-admin/` changed | `git diff --stat feat/phase1-news-pipeline -- . ':!news-admin'` is empty |

## Assumptions (the Phase 2 plan text was not available while building; please check these)

- **Inputs:** `.docx` (the daily layout), `.xlsx`/`.csv` (column names in docs/ALGORITHMS.md), pasted lines, single typed items.
- **New items start as `needs-check`,** so nothing is approved without an explicit rights decision.
- **`licensed` requires a non-empty "licence evidence" note** to approve. For `public-filing`, the source reference is optional but warned about. If the filing's own wording is pasted as a source excerpt, copying 8+ consecutive words blocks approval.
- **An exact duplicate on the same date blocks approval** until one copy is rejected. Similar items only warn.
- **The desktop vault keeps the web vault's cryptography and data-key wrapping,** so "Migrate from web vault" keeps the existing signing key, already trusted by the Worker. Old web items are not migrated.
- **Key rotation** needs the vault password and the word ROTATE. The old private key is destroyed and its public key kept as retired.
- **Signed files are saved where the owner chooses.** The app keeps a copy of each signed (public) edition in the vault, for "Save copy".

## Layout

```
news-admin/
  app/main.mjs            Electron main process: window, session hardening, IPC wiring, startup checks
  app/main/startup.mjs    second launch, startup timeout, renderer / page-load / main-process failures, exit codes
  app/main/diag.mjs       local startup log (fixed events, safe tokens only; never secrets)
  app/preload.cjs         sandboxed preload: exposes only newsAdmin.call()
  app/main/               IPC schemas (validate.mjs), handlers (handlers.mjs), file access (files.mjs), dev self-test
  app/core/               pure logic: zip, docx, sheet, paste, categories, rights, dedupe, sources, vault, store, phase1 bridge
  app/ui/                 the page (index.html, app.js, style.css)
  test/                   Node tests (core, IPC handlers, static checks) + fixtures
  test-electron/          Playwright tests of the real app
  scripts/                stage / build / test scripts (see below)
  lock/package-lock.txt   pinned dependency lock (see docs/LIMITATIONS.md, decision 1)
  docs/                   ALGORITHMS, SECURITY, WINDOWS-SMOKE-TEST, LIMITATIONS
  reports/                TEST-REPORT, SECURITY-AUDIT
```

## Build and test

- **Requirements:** Node 22. On Windows, `node news-admin/scripts/build-win.mjs` is all you need.
- **Unit, IPC and static tests (any OS):** `node --test news-admin/test/*.test.mjs`
- **Everything (Linux, as root; needs xvfb-run, strace, unshare, Python 3):** `news-admin/scripts/test-all.sh`
  1. Node tests.
  2. Electron UI tests as an unprivileged user with the OS sandbox on.
  3. strace + network-namespace test.
  4. Packaged-build test.
  5. Phase 1 compatibility through the real Phase 1 Worker.
  6. The frozen Phase 1 suite.
- **Windows `.exe`:** `node news-admin/scripts/build-win.mjs` prints the fuse readback, the packaged-file check and the SHA-256.
