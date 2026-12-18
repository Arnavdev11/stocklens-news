# News Admin - test report

- **Date:** 18 December 2026.
- **Branch:** `feat/phase2-news-admin` (local commits only), based on `feat/phase1-news-pipeline` at `08daaa6`.
- **Revisions:** company-name extraction removed; **DOCX list detection fixed** (numbering inherited from paragraph styles such as Word's "List Number"); **vault backward compatibility verified** against a vault created by the previous build, plus a read-only vault check; **password change now re-keys the vault** (audit finding HIGH-1); **before-restore copies can no longer overwrite each other**; **startup remediation** (second launch hands over, startup timeout, renderer and load failures handled, local startup log), **ZIP CRC-32 checking**, **temp-file cleanup**, **Electron 45.8.2**; all suites re-run on the final code.
- **Environment:** Linux x64; Node v22.23.5 / npm 10.9.9; Electron 45.8.2 (Chromium OS sandbox active, as an unprivileged user); xvfb.
- **Command:** `news-admin/scripts/test-all.sh`. Every suite below ran in one pass and finished with `ALL NEWS ADMIN TESTS PASSED`.

| # | Suite | Result |
|---|---|---|
| 1 | Node tests: `node --test news-admin/test/*.test.mjs` (core, IPC handlers, static) | **74 / 74 pass** |
| 2 | Electron UI tests: Playwright drives the real app (`scripts/test-electron.sh`) | **10 / 10 pass** |
| 3 | OS-level network test: strace of all processes + empty network namespace (`scripts/test-network.py`) | **10 / 10 checks pass** |
| 4 | Packaged-build test (`scripts/test-packaged.py`) | **16 / 16 checks pass** |
| 5 | Phase 1 compatibility through the real, unchanged Phase 1 Worker (`scripts/test-phase1-compat.mjs`) | **10 / 10 checks pass** |
| 6 | Frozen Phase 1 suite (`npm test`), with `news-admin/` present | **17 / 17 + Sender build check + 29 / 29 Worker tests pass** |
| 7 | Windows build (`scripts/build-win.mjs`) | **BUILD CHECK: PASS** (fuses read back from the `.exe`; packaged file list clean) |

**Built executable:** `StockLensNewsAdmin-0.2.0-portable-x64.exe`, 109,484,073 bytes, SHA-256 `62cc48f4d107f244a2327aa72822b7ac8a05947c66573dc52d730e7952e6cf48`. It is unsigned; see WINDOWS-SMOKE-TEST.md. **It predates the re-key fix**: it still has the HIGH-1 behaviour. A new `.exe` with the fix has not been built yet; that is a release step awaiting approval.

## Startup, ZIP and temp-file remediation (audit D1, D2, D4, D5)

**Node tests** (`startup.test.mjs` 8 tests, `zip-temp.test.mjs` 8 tests):
- **D1, second launch:** the running window is shown and focused, even if it never became ready, and the hand-over is logged. A second launch never exits the running app.
- **D2, window and renderer:**
  - The window is shown exactly once: on ready-to-show, or after the 10-second timeout.
  - A dead renderer locks the vault, reloads and notifies. More than 3 failures within 60 s end the app with exit code 3. Failures spread over time keep reloading, and a clean renderer exit is only logged.
  - Only a failure to load the app's own page ends the app (exit code 4). Blocked navigations, sub-frames and ERR_ABORTED are logged only, and URLs are never logged.
  - An unexpected main-process error logs its class name only and exits with code 5, even if the dialog or lock fails.
- **D2, startup log:**
  - Only fixed events and allow-listed fields are written. Every value is reduced to a token of at most 40 safe characters, so paths, script tags, line breaks and right-to-left marks are removed.
  - The file is capped at 64 KB and keeps the newest whole lines, with permissions 0600 on Linux.
  - Logging never throws, and the vault check ignores the log.
- **D4, ZIP checksums:**
  - The CRC-32 gives the standard check value and matches zlib on 200 KB of random data.
  - A stored part altered by one bit (same size) is refused with "checksum mismatch in word/document.xml"; so are deflated DOCX and XLSX parts whose recorded checksum is wrong.
  - Through IPC, the owner sees the reason and nothing is imported.
- **D5, temp files:**
  - A Save that fails at the write (a partial temp file) or at the rename leaves no temp file, and the chosen file is unchanged.
  - A temp name that is already taken is never touched.
  - A vault save that fails at the `.prev` copy or the rename leaves no `news-admin.vault.tmp`. A stale scratch file is replaced, and a folder in its place is left alone (the save is refused).
  - Through IPC, a failed password change and a failed backup leave no temp file, and the old password still opens the vault.
- **Mutation check:** against the previous `zip.mjs` and `files.mjs`, 7 of the 8 D4/D5 tests fail. The one that passes only checks the CRC values themselves.

**Electron UI** (`test-electron/startup.test.mjs`, 4 tests, real app, OS sandbox on):
- startup is logged (versions only);
- a second launch exits with code 0 within 30 s, the minimised window is restored, there is still one window, and both instances logged the hand-over;
- `forcefullyCrashRenderer()` leads to: renderer-gone logged, the vault locked, the window reloaded, the notice shown, and the vault opening again;
- the log contains no password, news text, key-material words or paths, and every line matches the safe format.

**Packaged build** (6 new checks):
- a refused `--user-data-dir` makes the app write nothing there;
- the first instance keeps running and a second launch exits with code 0;
- the hand-over is logged by both instances;
- startup and window-shown are logged with `packaged=yes`;
- every log line is in the safe format, with no paths.

## 1. Node tests (74, including the 16 above)

**Before-restore copies are never overwritten** (`before-restore.test.mjs`, 5 tests). Previously, two restores within the same clock second used the same `before-restore` name, and the second copy replaced the first.
- Three restores in the same second keep three copies (`…-113000`, `-2`, `-3`). Each copy holds the vault exactly as it was just before its own restore, and the read-only vault check lists all three.
- Files already holding the would-be names (`…-113000` and `-2`) are left byte-identical; the new copy becomes `-3`.
- With all 999 names for that second taken, the restore is refused. The vault is not replaced, and no file is added or changed.
- A copy that fails midway removes only its own partial file. The vault and the existing copies are unchanged, and the next restore works.
- Only exact names are allowed (`-2` … `-999`); `-1`, `-01`, `-1000`, path tricks and bad stamps are never listed, read or written.
- **Mutation check:** run against the previous `files.mjs`, all 5 tests fail; all three restores reuse the same name.


**Password change = re-key** (`password-rekey.test.mjs`, 8 tests: the HIGH-1 security regression). An attacker implemented independently of the app's code takes an older vault copy with its password and recovers the raw data key. It then tries to decrypt newer files and unwrap their signing key. A positive control shows it succeeds on the copy it holds.
- Old password + the pre-change file cannot decrypt the file written by the change, nor a later save; cannot unwrap the re-wrapped signing key; the raw data keys differ. The app refuses the old password on the new file.
- A chain of changes A→B→C: three different data keys; neither (A, A-copy) nor (B, B-copy) opens the C file.
- Only `wrapped_private`/`iv` change. Key id, public key, sequence, items and history are identical. The re-wrapped key stays non-extractable, and signing continues with a higher sequence. Phase 1 verifies with the **unchanged** trusted key.
- A wrong current password, a weak or mismatched new password, or a damaged file is refused. A vault without a signing key also re-keys.
- **Through IPC:**
  - after a change, the backup file is untouched, and `.prev` is the pre-change save;
  - neither the backup nor `.prev` (with the old password) can open the new vault or a later save;
  - lock, then the old password is refused and the new one opens;
  - signing continues with the same key; both editions verify with Phase 1, and history is kept;
  - the pre-change backup restores only with its own (old) password, keeping a `before-restore` copy; a backup made after the change restores with the new one.
- A failed write during the change leaves the vault file and the open session unchanged (the old password still opens).
- **Compatibility:**
  - the 0.2.0 build's vault opens unchanged, re-keys, keeps key `k_b4d2335616e22447` and sequence `1797540605177`, and signs a higher sequence;
  - a vault migrated from the web News Admin re-keys away from the web vault's data key (the web vault file is never written).
- **Mutation check:** run against the code before the fix, the attacker tests fail with "old data key decrypts the NEW file".
- **Cross-build (manual check):** the 0.2.0 build's vault code opens a re-keyed vault (same key and sequence). A save made by that code still opens in the new build.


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
- **Password change:** re-keys the vault (new data key; signing key re-wrapped); data, signing key and sequence are kept; the old data key cannot unwrap the re-wrapped key.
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
