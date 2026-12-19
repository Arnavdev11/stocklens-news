# News Admin - security audit (self-review)

This is the developer's own review against the owner's mandatory requirements, with the evidence for each. It is not an independent audit, and passing tests do not make the app "completely secure" (see the last section).

## Requirements

| Requirement | Status | Evidence |
|---|---|---|
| Main process enforces strict boundaries | Met | docs/SECURITY.md table; static test; UI tests |
| `nodeIntegration: false`, `contextIsolation: true`, sandbox | Met | read back from the running window (UI test 1); `app.enableSandbox()` for all processes; tests ran with Chromium's OS sandbox active |
| Every IPC request validated | Met | `app/main/validate.mjs` (exact schemas); sender-frame check; handler tests including a 600-request fuzz; UI test with a spoofed second window |
| Filesystem restricted to the data folder and user-picked files | Met | `app/main/files.mjs` (fixed names, allow-list); no IPC schema carries a path (test); dialogs are opened by the main process |
| Network blocked at the Electron session **and tested at OS level** (not CSP alone) | Met | session `onBeforeRequest` cancel-all, DNS mapped to NOTFOUND, background networking off; probes below the CSP are cancelled; strace shows no IPv4/IPv6 connect/bind/listen/send by any app process, with a negative control; the app works in an empty network namespace |
| No local server or network listener | Met | strace: the only listener is the single-instance Unix-domain socket; packaged build refuses `--remote-debugging-*` / `--inspect` |
| Private keys never in plaintext | Met | wrapped at creation; non-extractable while open; export attempts fail (tests); rotation drops the old wrapped key |
| Vault encryption, backup, restoration, password change (re-key) and key rotation tested | Met | `core.test.mjs`, `handlers.test.mjs`, UI test 3 |
| No key material in logs, IPC, exports or errors | Met | `handlers.test.mjs` scans every reply, error, log line, the export, the backup and every data-folder file; errors are allow-listed; logs carry the channel and error class only, in development builds only |
| Electron supply-chain and update risks documented | Met | docs/SECURITY.md "Electron supply-chain and update risks" |
| No claim of complete security | Met | docs/SECURITY.md "What is NOT claimed"; this section |
| Phase 1 frozen; nothing outside `news-admin/` | Met | `git diff --stat feat/phase1-news-pipeline -- . ':!news-admin'` is empty; Phase 1 suite passes unchanged |

## Issues found and fixed during this work

1. **Session filter not exercised.** The first network probes were all stopped by the CSP, so the session-level block was never tested. Added probes below the CSP (`session.fetch`, page load in a second window); 3 requests are now cancelled by the session filter.
2. **Remote debugging not covered by fuses.** Chromium's `--remote-debugging-port`/`--remote-debugging-pipe` (a local control port) is not covered by Electron fuses. The packaged app now refuses to start with these and other weakening switches, verified with strace (no listener is opened).
3. **Idle lock depended on a request.** The idle lock only happened on the next request, so keys stayed in memory while the app sat idle. A main-process timer now drops them after 15 idle minutes (tested).
4. **Weak spoofed-sender test.** The test window had no bridge at all, so it failed trivially. It now uses the real preload, so the main process's sender check is what refuses it.
5. **Sequence rollback.** A sign whose file write fails could have consumed a sequence number in memory. State changes now roll back on any error (tested, including after reopening).
6. **Password change did not re-key (HIGH-1, found in the final release audit).** A password change re-wrapped the *same* data key, so the old password plus any older copy (backup, `.prev`, `before-restore`) recovered the data key. That key decrypted every later save and unwrapped the signing key stored in it. SECURITY.md wrongly said "the old password stops working". **Fixed:**
   - a password change now creates a new random data key, re-encrypts the vault and re-wraps the signing key inside WebCrypto;
   - key id and sequence are kept, and the result is verified before it is written;
   - `test/password-rekey.test.mjs` (8 tests) uses an attacker implemented independently of the app, with positive controls. The tests fail against the old code and pass with the fix.
   - Older copies still open with their old password and hold the same signing key. This is documented, and the remedy for a suspected leak is a key rotation.
7. **Before-restore copies could overwrite each other** (found while reviewing HIGH-1). Two restores within the same clock second produced the same `before-restore` name, so the second copy replaced the first. **Fixed:** each copy is now created with exclusive creation (`COPYFILE_EXCL`), so the operating system never replaces an existing file. A taken name gets the next suffix (`-2` … `-999`), and a failed copy removes only its own partial file. `test/before-restore.test.mjs` (5 tests) covers this; the tests fail against the old code.
8. **SECURITY.md overstated the password-change failure path.** It said "nothing is written". A write that fails after its first step can leave `news-admin.vault.tmp` (encrypted under the new password; the next save removes it). It now says that the vault file is not changed, and mentions the `.tmp` file.
9. **Second launch exited silently (D1, final audit).** When another instance held the single-instance lock, a launch exited with code 0 and showed nothing. Reproduced on the packaged build; this is a likely cause of the Windows report "exit code 0, no window". **Fixed:** the running window is restored and focused, and both instances write it to the startup log.
10. **No startup diagnostics (D2).** The window was shown only on ready-to-show; renderer crashes and page-load failures were not handled; the packaged app logged nothing. **Fixed:**
    - a 10-second show timeout;
    - a dead renderer locks the vault and reloads, and repeated failures exit with code 3;
    - a failure to load the app's own page exits with code 4, and an unexpected main-process error with code 5;
    - a local, capped startup log with fixed events and safe tokens only. A refused command-line switch writes nothing.
11. **ZIP parts not checksummed (D4).** Only sizes were checked. **Fixed:** every part's CRC-32 must match the ZIP directory.
12. **Temp files left behind (D5).** A failed save could leave `news-admin.vault.tmp` (under a new password) or a `.tmp-<pid>` file beside a chosen file. **Fixed:** the app's own temp files are removed on failure, Save temp files are created exclusively under random names, and existing files are never touched.
13. **Electron 45.8.1 lacked 17 Chromium security fixes.** **Updated** to 45.8.2 (Chromium 156.0.8078.159). The lock change is limited to the Electron entry, and its integrity hash matches the npm registry.
14. **Docs overstated or outdated (D3).** Corrected:
    - "no private key in plaintext, anywhere" (keys are in memory while the vault is open);
    - password memory (strings cannot be wiped);
    - Windows status (partly checked; the startup failure; signing test not done);
    - a "does not open" troubleshooting section, startup diagnostics and exit codes.

## Residual risks (accepted or for the owner to decide)

See docs/LIMITATIONS.md. Main points:
- the machine is the root of trust while the vault is open;
- no auto-update: Electron fixes need a manual rebuild;
- unsigned `.exe`;
- the pinned lock protects against later tampering, not against a bad release;
- portable self-extraction to a temporary folder;
- PBKDF2 kept for compatibility with the existing vault;
- the Windows binary was built and inspected but not executed here.
