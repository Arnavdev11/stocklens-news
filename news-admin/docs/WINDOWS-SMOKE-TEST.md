# Windows smoke test (manual, about 30 minutes)

Use a Windows 10/11 x64 PC, signed in as a **standard (non-administrator)** user. Nothing here touches GetStockLens, Cloudflare or GitHub.

## 0. Get the program

**Either** use the `.exe` delivered with this review package. First check its SHA-256 matches the one in the test report: open PowerShell and run `Get-FileHash .\StockLensNewsAdmin-0.2.0-portable-x64.exe -Algorithm SHA256`.

**Or** build it yourself. You need Node 22 and Git.

```
git checkout feat/phase2-news-admin
node news-admin/scripts/build-win.mjs
```

The build prints `BUILD CHECK: PASS`, the fuse list and the SHA-256. The `.exe` is written to the folder `..\stocklens-news-admin-build\dist\`, beside the repository and outside it.

## 1. Start without administrator rights

| Step | Expected |
|---|---|
| Double-click the `.exe` | SmartScreen may say "Windows protected your PC" (the program is unsigned): choose More info → Run anyway. **No UAC (administrator) prompt** appears. The window "StockLens News Admin" opens with the "offline" badge. |
| Start it a second time while it runs | No second window: the running window comes to the front (also when it was minimised). The second start exits with code 0. |
| From PowerShell: `& .\StockLens*.exe --remote-debugging-port=9222` | It refuses to start (exits). |

## If the app does not open (nothing appears)

Nothing below needs a password or touches a vault. Do it in the Windows account where the problem happens.
1. Wait 15 seconds: the window is shown after 10 seconds even if its page is slow to signal that it is ready.
2. **Task Manager → Details:** if `StockLens News Admin.exe` is listed, a copy is already running in this account. Starting the `.exe` again now brings that window to the front. If no window appears, end those processes and start it once more.
3. **Exit code:** in Command Prompt run `start /wait "" "<full path to the .exe>"`, then `echo %errorlevel%`. See SECURITY.md, "Startup diagnostics", for the meaning of 0, 2, 3, 4 and 5.
4. **Startup log:** open `%APPDATA%\StockLens News Admin\vault\news-admin-startup.log` in Notepad. It holds only timestamps, event names, versions and error codes: no password, key, news text or path. You can send it as it is.
   - No log file at all: the program itself never started. Check Windows Security → Protection history, and Event Viewer → Windows Logs → Application.
   - `single-instance-lock-not-obtained` with no `second-launch-received` from a running copy: Windows refused the single-instance lock in this account. Send the log.
5. Also note any leftover `ns*.tmp` folders in `%TEMP%`: they mean an earlier start is still running or crashed.

## 2. Network: confirm nothing goes out

1. Open **Resource Monitor** (`resmon`) → Network tab → tick the News Admin processes, or run `Get-NetTCPConnection | ? OwningProcess -in (Get-Process "StockLens*").Id` in PowerShell.
2. Use the app through steps 3-6.

**Expected:** no TCP connections and no listening ports belong to the News Admin processes at any time.

**Optional stronger check:** add a Windows Defender Firewall **outbound block** rule for the `.exe`, or simply disconnect Wi-Fi/Ethernet. Everything below must still work.

## If "cannot open: wrong password or damaged file" appears for a vault that opened before

Investigated with the previous build (commit `821449d`) and the new build:
- both read the same file, `%APPDATA%\StockLens News Admin\vault\news-admin.vault`;
- the vault code and format were identical at that point (a later fix, "password change = re-key", changes how a password change works, but not the file format);
- a vault created by the previous build opens in the new build with the same password, signing key and sequence (automated regression test).

The message appears when the password typed is not the vault's **current** password. That is the case after **Change password** (step 3 below asks you to try it) or after **Restore a backup**, which gives the vault the backup's password.

Safe procedure (nothing is reset, overwritten, migrated or deleted):
1. Close News Admin. In File Explorer open `%APPDATA%\StockLens News Admin\vault` and **copy the whole folder** somewhere safe (for example to `Documents\NewsAdmin-vault-copy`). Work only with the original; the copy is your untouched safety net.
2. Start the new `.exe`. On the "Open the vault" screen click **Check vault files** (no password needed; read-only).
   - `news-admin.vault` should show `Status: stocklens-news-admin-desktop v1`. If it says NOT readable, stop and send me the message shown (it contains no secrets).
   - Compare the **password-lock IDs**. If `news-admin.vault.prev` (or a `before-restore` copy) shows a *different* ID from `news-admin.vault`, the password was changed (or a backup restored) at that save.
   - **Check a backup file…** shows the ID of any backup you saved. A backup with a different ID from the vault opens with the password that was in use when that backup was made.
3. Try the password you set with **Change password**, if you used it. Type it, don't paste it: pasted text can carry a hidden trailing space or line break.
4. If none works, do nothing else; send me the Check vault files table. It shows only file names, save times, sizes and lock IDs: no password, no key, no news text.

Your signing key and sequence are inside the encrypted vault. They are preserved whichever password opens it; nothing above changes them.

## 3. Vault

| Step | Expected |
|---|---|
| Create a vault with a 12+ character password | "Vault and signing key created"; a key id `k_…` is shown, and Trusted keys shows the public key list. |
| Lock, then open with a wrong password | "wrong password or damaged file". |
| Open with the right password | Opens. |
| **Or, to keep your existing signing key:** on first start choose "Migrate from the web News Admin" and pick your web vault file | The same key id as your web News Admin; the trusted public key is unchanged. |
| Save encrypted backup… | A `.vault` file. Open it in Notepad: only base64 ciphertext; no news text, no key. |
| Change password, lock, open with the new one | Works, and the old password is refused on the vault. The key id and Trusted keys list are **unchanged**. |
| After the change, click **Check vault files** | `news-admin.vault` shows a **new** password-lock ID; `news-admin.vault.prev` still shows the old one (the save before the change). |
| Note on old copies | Backups, `.prev` and `before-restore` copies made **before** the change still open with the **old** password and contain the same signing key. They cannot open anything saved **after** the change. If you think an old password leaked: change the password, then Rotate the signing key and update the trusted key. |
| Data folder | `%APPDATA%\StockLens News Admin\vault\` contains `news-admin.vault` (and `.prev` after a second save). Nothing else is written outside it except files you choose. |

## 4. Import

| Step | Expected |
|---|---|
| Import → Word document → your daily `.docx` | Report: items per category (sample: 47 = 9/5/7/13/10/3), problems and notes, and any held-back "Expansion / Capex" / "Other news" lines listed and **not** imported. Edition date taken from the title. |
| Import `StockLens_Word_Import_Test.docx` and `StockLens_Word_Import_Test_Numbered.docx` (the two files that failed) | Each numbered-list paragraph (Word's Numbering button or the "List Number" / "List Bullet" style) under a category heading is imported. The report must **not** show "not a numbered list item". Ordinary explanatory paragraphs appear under Notes as "ignored (explanatory text…)". Lines whose "1." was typed by hand appear under Problems as "typed numbering"; that is expected. |
| Import the repository's `news-admin/test/fixtures/docx/list-number-style.docx` (tick "Use the edition date above") | 8 items (Order Wins 2, Acquisitions 1, Mergers & JVs 1, Fundraising 2, Management Changes 1, Credit Ratings 1), 2 held back, 1 explanatory paragraph ignored. |
| Import a spreadsheet whose Category column differs from the chosen batch category | Every row gets the batch category; each differing row shows a note. Rows marked Expansion / Capex or Other are held back. |
| Paste a few lines | One item per line; "1." / "-" markers removed and noted. |

## 5. Review

| Step | Expected |
|---|---|
| Every new item | Status draft, rights **needs-check**; Approve is refused with a needs-check message. |
| Set rights to not-cleared → Approve | Refused. |
| Set licensed without evidence → Approve | Refused ("record the licence or permission evidence"). |
| Set public-filing, leave company / NSE symbol / source empty → Approve | Approved, with a warning that a public filing is not permission to republish. |
| Paste the filing's own wording in "Source excerpt", where your text copies 8+ consecutive words → Approve | Refused. |
| Company and NSE symbol fields | Empty after import (unless a spreadsheet has those columns); nothing is extracted from the headline. Type anything or leave empty: saving, approving and signing never depend on them. |
| Same wording twice on one date | Both blocked until one is rejected. |

## 6. Sign

| Step | Expected |
|---|---|
| Edition → Preview for the date | Counts per category, items in order, next sequence, document_sha256; Sign is enabled only after ticking the confirmation box. |
| Sign and save… | A `stocklens-edition-<date>-<sequence>.json` file. |
| Save trusted-keys.json (Vault tab), build a Sender page with it: `node sender/build.js --submit-url https://stocklens-news-submit.example.workers.dev --trusted-keys trusted-keys.json --out check.html`, open `check.html` and load the signed file | "Signature verified locally": Phase 1 compatibility, checked without sending anything (don't press Send; that address is a placeholder). |
| Withdraw (type WITHDRAW) for that date | A `stocklens-withdraw-…json` file that the Sender also verifies. |
| History | Both signed files listed; "Save copy…" writes an identical file. |

## 7. Idle lock and exit

Leave the app untouched for 16 minutes: it returns to "Open the vault". Close the window: the process exits.

Please send back the step numbers that did not behave as expected, with any message shown.
