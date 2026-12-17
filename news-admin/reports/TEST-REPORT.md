# News Admin - test report

- **Date:** 18 December 2026.
- **Branch:** `feat/phase2-news-admin` (local commits only), based on `feat/phase1-news-pipeline` at `08daaa6`.
- **Revisions:** company-name extraction removed; **DOCX list detection fixed** (numbering inherited from paragraph styles such as Word's "List Number"); **vault backward compatibility verified** against a vault created by the previous build, plus a read-only vault check; all suites re-run on the final code.
- **Environment:** Linux x64; Node v22.23.5 / npm 10.9.9; Electron 45.8.1 (Chromium OS sandbox active, as an unprivileged user); xvfb.
- **Command:** `news-admin/scripts/test-all.sh`. Every suite below ran in one pass and finished with `ALL NEWS ADMIN TESTS PASSED`.

| # | Suite | Result |
|---|---|---|
| 1 | Node tests: `node --test news-admin/test/*.test.mjs` (core, IPC handlers, static) | **45 / 45 pass** |
| 2 | Electron UI tests: Playwright drives the real app (`scripts/test-electron.sh`) | **6 / 6 pass** |
| 3 | OS-level network test: strace of all processes + empty network namespace (`scripts/test-network.py`) | **10 / 10 checks pass** |
| 4 | Packaged-build test (`scripts/test-packaged.py`) | **10 / 10 checks pass** |
| 5 | Phase 1 compatibility through the real, unchanged Phase 1 Worker (`scripts/test-phase1-compat.mjs`) | **10 / 10 checks pass** |
| 6 | Frozen Phase 1 suite (`npm test`), with `news-admin/` present | **17 / 17 + Sender build check + 29 / 29 Worker tests pass** |
| 7 | Windows build (`scripts/build-win.mjs`) | **BUILD CHECK: PASS** (fuses read back from the `.exe`; packaged file list clean) |

**Built executable:** `StockLensNewsAdmin-0.2.0-portable-x64.exe`, 109,484,073 bytes, SHA-256 `62cc48f4d107f244a2327aa72822b7ac8a05947c66573dc52d730e7952e6cf48`. It is unsigned and was not run on Windows; see WINDOWS-SMOKE-TEST.md.

## 1. Node tests (45)

**Backward compatibility** (`compat.test.mjs`, 4 tests). The fixture `prev-build-0.2.0-vault.txt` was created by the **previous build** (commit `821449d`, the code of the earlier `.exe`), driven through its real Electron UI. It contains a signed edition.
- The current build opens the fixture with its password: signing key `k_b4d2335616e22447` and last sequence `1797540605177` are unchanged; items and the signed edition are intact. The previous build's signed edition verifies with Phase 1.
- Through the app's IPC: opening and locking write nothing to the vault file. A new edition is signed with the **same** key and a **higher** sequence.
- The read-only vault check works with the vault locked and writes nothing. It shows the same password-lock ID for ordinary saves, and a different one after a password change. A backup made before the change keeps the old ID and opens with the old password. No password or key material appears in its output.
- The check also describes the previous build's vault, a web vault, and damaged files, without opening them.


**Input parsing:**
- **DOCX (synthetic):** six categories, exact wording (₹, Hindi), held-back sections, title date, subtitle ignored.
- **DOCX problems:** unknown headings are reported (their items never imported); explanatory paragraphs are ignored with a note.
- **Real Word files made with python-docx** (`docx-styles.test.mjs`, 5 tests):
  - built-in "List Number" items under Heading 1 headings (numbering inherited from the style), with a "List Bullet" item;
  - typed bold numbered headings; a custom style based on "List Number"; numbering switched off (numId 0); a sub-level entry; typed "1." numbering; an unknown heading;
  - headings numbered by Word itself;
  - numbering set directly on the paragraph (the sample's layout);
  - the style and numbering resolution details, including a style cycle.
- **Hostile files are refused:** not a docx, macros, a 40 MB zip bomb, the encrypted flag, a truncated file.
- **The owner's real sample** (on this machine only; not committed): 47 items, 9/5/7/13/10/3; no problems; every text passes Phase 1's text rules.
- **Title dates:** valid and invalid.
- **Spreadsheets (.xlsx and .csv):**
  - the batch category overrides the Category column, with a note;
  - unrecognised categories are noted;
  - held-back rows are held;
  - the NSE symbol is optional;
  - ignored columns are reported;
  - a missing headline column is refused;
  - a held-back category cannot be a batch category.
- **Paste:** list markers are removed and noted; headings are skipped; held-back sections are held.
- **No company extraction:** the extraction module does not exist (static test); imported headlines are kept exactly; company and NSE symbol start empty; no company warnings.
- **Heading classification:** six categories, held back, unknown.

**Rights:**
- the five statuses;
- `needs-check` and `not-cleared` block;
- `licensed` needs evidence;
- `public-filing` warns, and blocks 8+ copied words when a source excerpt is given.

**document_sha256:**
- a single DOCX gives the file hash;
- mixed sources give the documented list hash, independent of order;
- a single non-docx source uses the list hash;
- CRLF is normalised for text;
- fixed vectors;
- bad inputs are refused.

**Vault and keys:**
- **Seal and open:** create, seal and open work; the wrong password is refused.
- **Tampering refused:** changed ciphertext, a changed (authenticated) header, a weakened KDF, an extra field. No plain text in the file.
- **Decompression bomb** inside a validly encrypted vault is refused.
- **Password change:** the data and signing key are kept, and the old password stops working.
- **Signing key:**
  - non-extractable and sign-only;
  - pkcs8 and jwk export both fail;
  - bound to its vault's data key;
  - a damaged or swapped public key is refused.
- **Key rotation:** the new key is active; the old one is retired without its private part; sequences keep increasing.
- **Web-vault migration:** uses a fixture created by the web News Admin's own code. The same key id works in the desktop vault, and the last sequence carries over.

**Full flow:**
- **Import → review → sign:**
  - import → rights gates → approve → sign;
  - **Phase 1's `checkEditionText` accepts the edition**;
  - correction (higher sequence, REPLACE warning);
  - withdrawal accepted by Phase 1;
  - withdrawal of an unsigned date refused.
- **Duplicates:** both copies are blocked until one is rejected; mixed DOCX and paste sources give the list hash.
- **Signing re-checks rights:** an approved item whose rights were changed afterwards is refused at signing.
- **Edits:** text cannot be edited while approved; control characters in the item **text** are refused. NSE symbol and company are free text and are never refused: any value is kept as entered ("anything goes!"); control characters in them are removed and values over 60 / 300 characters shortened, each with a note on the item.
- **Old edition dates** are refused by Phase 1's time rules.

**IPC handlers (plain Node, the same code the app runs):**
- **Validation:** unknown channel, missing and extra fields, wrong types, oversized values, path-like ids, prototype objects, arrays. No channel takes a path.
- **Fuzzing:** 600 random requests: never an unexpected success, never a crash.
- **Vault lifecycle:**
  - wrong password refused;
  - idle auto-lock triggered by a request;
  - **idle lock by the timer**, with key, signer and state all dropped.
- **Backup and restore:**
  - the backup is encrypted;
  - restore needs the password;
  - the previous vault is kept;
  - junk and oversized files are refused.
- **Password change, key rotation and export:**
  - password change works;
  - rotation needs the password and "ROTATE";
  - the trusted-keys export is public-only and valid for Phase 1.
- **Migration:** works only on first start.
- **Full flow through IPC:**
  - DOCX + XLSX + paste;
  - a cancelled Save signs nothing;
  - the signed file is accepted by Phase 1;
  - withdrawal;
  - save-copy gives an identical file;
  - the edition list has no text.
- **Failed file write:** vault unchanged, no sequence consumed, still true after reopening.
- **No key material:** no wrapped private key, password or plain text in any reply, error, log, export, backup or data-folder file.
- **Rights gates through IPC:**
  - nothing extracted from headlines; headlines kept exactly;
  - company, NSE symbol and source optional; free-text values (e.g. "not a real symbol $$") never block saving or approval;
  - public-filing approval with its warning;
  - licensed without evidence refused.

**Static checks:**
- no networking, process or VM modules in the app code;
- no `innerHTML` or `eval` in the renderer;
- the preload exposes one function, and its channel list equals the validator's;
- the hardened window, session and switch settings are present;
- no key material in any `news-admin` file.

## 2. Electron UI tests (6), OS sandbox active

1. **Window security:**
   - the window preferences read back from the running app: sandbox, contextIsolation, no nodeIntegration, no webview, `app://ui/index.html`;
   - in the renderer `require` and `process` are undefined, and the bridge is frozen and exposes only `call`;
   - the CSP is present;
   - `window.open` is refused;
   - **a second window with the real preload is refused by the main process**;
   - malformed and unknown IPC requests are refused.
2. **Full UI flow:**
   - create a vault;
   - import a DOCX through the UI (7 items, 2 held back, listed);
   - review shows needs-check, and Approve is refused;
   - set rights and approve all;
   - edition preview; Sign is disabled until confirmed;
   - sign and save; **Phase 1 accepts the saved file**;
   - History lists it;
   - lock; tabs disabled; wrong password refused; reopen.
3. **UI import of a real Word file in the "List Number" style:** 8 items, 2 held back, explanatory text noted, no "not a numbered list item".
4. **Backup from the UI:** an encrypted file only, with no news text and no wrapped key.
5. **Navigation:** navigating away (from the page or from main) is refused, and the URL stays `app://ui/index.html`.
6. **Previous build's vault in the current app** (`compat.test.mjs`): the fixture is placed in the data folder. "Check vault files" works while locked and changes nothing. The vault opens through the UI with the same key, 2 items, 1 signed edition and the same sequence. Opening and locking leave the file byte-identical.

## 3. OS-level network test

| Check | Result |
|---|---|
| Self-test completed: vault, import, approve, preview | ok |
| Renderer: fetch, fetch to a raw IP, WebSocket, image loads blocked | ok |
| Renderer: no Node; only `newsAdmin.call` exposed | ok |
| Renderer: `window.open` refused | ok |
| IPC: unknown channel and extra fields refused | ok |
| Main process: `fetch()` disabled | ok |
| **Session layer (below CSP):** `session.fetch` to a host and to an IP, and a page load in a second window, all cancelled by the session filter (3 cancelled) | ok |
| **strace of all app processes:** no IPv4/IPv6 `connect`, `bind`, `listen` or `sendto`/`sendmsg` | ok |
| Negative control: a real `connect()` and TCP `listen()` are detected by the same analyser | ok |
| **The app works fully inside a network namespace with no interfaces** | ok |

## 4. Packaged-build test

The Linux `dir` target, built with the same configuration and fuses as the `.exe`:

| Check | Result |
|---|---|
| `ELECTRON_RUN_AS_NODE=1` does not give a Node runtime | ok |
| `--remote-debugging-port`, `--inspect`, `--no-sandbox`, `--user-data-dir`, `--remote-debugging-pipe`, `--disable-web-security`: refuses to start, and opens no network listener (strace) | 6 × ok |
| The development self-test cannot run in a packaged build | ok |
| Normal start with `NODE_OPTIONS=--inspect`: no IPv4/IPv6 connect, bind, listen or send | ok |
| The packaged app actually started | ok |

## 5. Phase 1 compatibility (real Phase 1 Worker in `wrangler dev --local`, Phase 1 fake Pages, Phase 1 feed reader)

| Check | Result |
|---|---|
| The News Admin-signed edition is accepted and published (HTTP 202) | ok |
| The public feed verifies with Phase 1's reader | ok |
| The published edition file is byte-identical to the file News Admin saved | ok |
| All 7 items are published; held-back items are absent | ok |
| Re-sending the same file is safe | ok |
| A correction is accepted and replaces the date | ok |
| The feed verifies after the correction | ok |
| The superseded first edition cannot come back | ok |
| The withdrawal is accepted | ok |
| The date is gone from the public feed | ok |

## Not tested here

- **Running the `.exe` on Windows:** Windows sandbox, ASAR integrity enforcement (Windows and macOS only), SmartScreen, `%APPDATA%`, native dialogs, a Windows Firewall block. See WINDOWS-SMOKE-TEST.md.
- **Real Cloudflare:** the Phase 1 deploy remains the owner's separate step.
- **Accessibility and visual design review** of the UI.
