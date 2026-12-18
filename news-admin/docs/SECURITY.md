# News Admin - security design

The app is an **offline** Windows desktop program (Electron, portable `.exe`, no administrator rights). It turns the owner's reviewed news into Phase 1 signed editions. It never sends anything anywhere: the signed file is carried to the Sender page by the owner.

## Boundaries enforced

| Boundary | How | Tested by |
|---|---|---|
| Renderer has no Node.js | `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` (also in workers and sub-frames), `app.enableSandbox()` for every process, `webviewTag: false` | UI test (window preferences read back; `require`/`process` undefined); static test |
| Renderer can reach only one function | preload exposes a frozen `newsAdmin.call(channel, payload)` for a fixed list of 29 channels (two of them, `vault:check` and `vault:check-file`, are read-only and need no password); no `ipcRenderer`, no events | UI test; static test (preload list equals validator list) |
| Every IPC request validated | per-channel schema: exact keys, types, lengths, formats, enums; plain objects only; 400 KB cap; nothing carries a file path | `handlers.test.mjs` (validation + 600-request fuzz) |
| Only the app's own window may call | main checks the sender is the app window's main frame at `app://ui/` | UI test: a second window with the real preload is refused |
| No navigation, pop-ups, webviews, downloads, permissions | `will-navigate`, `will-frame-navigate`, `will-redirect` prevented; `setWindowOpenHandler` deny; `will-attach-webview` prevented; `will-download` prevented; permission request/check/device/display-media handlers deny all | UI test (navigation and `window.open` refused) |
| **Network blocked at the session** (not only CSP) | `webRequest.onBeforeRequest` cancels every URL except `app://ui/…`; DNS for every host mapped to NOTFOUND (`host-resolver-rules`); background networking, component updates, pings, domain reliability, breakpad, sync switched off; spell-check downloads off | `test-network.py`: requests made **below** the CSP (session fetch, page load in a second window) are cancelled |
| **Network blocked at OS level (tested)** | the main process imports no networking module (static test) and its `fetch` is disabled | `test-network.py`: strace of the whole app (all processes) shows no IPv4/IPv6 connect, bind, listen or send. The app also runs fully inside a network namespace with no interfaces. A negative control proves the analyser catches a real connect and listen |
| No network listener | none created; the only listening socket is Electron's single-instance lock, a local Unix-domain socket on Linux (a local OS lock on Windows), not a network port | strace analysis |
| Strict CSP | `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; …` as a response header **and** a meta tag; `textContent` rendering only | static test (no innerHTML/eval) |
| Filesystem limited | only `<userData>/vault/` with fixed file names (vault, `.prev`, `.tmp`, `before-restore-<stamp>` copies, created exclusively and never overwritten: a taken name gets `-2`, `-3`, …), and files the owner picks in a native dialog **opened by the main process** during that request | static test (no path in any IPC schema); handler tests |
| Packaged binary hardening | Electron fuses, read back from the built `.exe`: RunAsNode off; NODE_OPTIONS ignored; `--inspect` ignored; embedded ASAR integrity on; app loaded only from ASAR; file:// gets no extra privileges; cookie encryption on. The packaged app **refuses to start** with debugging or weakening switches (`--remote-debugging-port/pipe`, `--inspect`, `--no-sandbox`, `--disable-web-security`, `--user-data-dir`, proxy and host-rule switches, …) | `build-win.mjs` (fuse readback, packaged file list); `test-packaged.py` (behaviour on the Linux packaged build with the same configuration) |
| Imported Office files checked | ZIP reader: size and part-count limits, macros, encryption and ZIP64 refused, and every part's CRC-32 compared with the checksum in the ZIP directory (an altered part is refused); XML read without DTDs or entity expansion | `core.test.mjs`, `zip-temp.test.mjs` |
| Temporary files cleaned up | the vault's fixed-name scratch file and Save-dialog temp files (random name, created exclusively) are removed again if a save fails; an existing file is never overwritten or deleted by a temp file | `zip-temp.test.mjs` |
| Startup failures visible, not silent | a second launch hands over to the running window (exit code 0); the window is shown after 10 s even if the page never signals ready; a dead renderer locks the vault and reloads; a page that cannot load, or an unexpected main-process error, closes the app with a message and an exit code; all of it is written to a local startup log with no secrets (see "Startup diagnostics") | `startup.test.mjs`, `test-electron/startup.test.mjs`, `test-packaged.py` |
| Development self-test not shipped | excluded from the package; also gated by `!app.isPackaged` | `build-win.mjs` file list; `test-packaged.py` |

## Keys and secrets

- **No private key stored in plaintext.** (While the vault is open, the key necessarily exists in the app's process memory; see below.)
  - The ECDSA P-256 key is generated and **immediately wrapped** with the vault's current data key; only the wrapped bytes exist, inside the encrypted vault.
  - While the vault is open it is unwrapped as a **non-extractable, sign-only** CryptoKey. Exporting it fails (tested), and a self-test signature proves it matches its public key.
  - Key rotation deletes the old wrapped private key; the old public key is kept as "retired".
- **Never exposed through IPC, logs, exports or errors.**
  - Replies carry only public data: key id, public key, items, editions.
  - Errors shown come only from the app's own error classes. Anything else becomes "Something went wrong; nothing was changed."
  - Logs carry only the channel name and the error class, and only in development builds.
  - `handlers.test.mjs` checks every reply, error, log line, the trusted-keys export, the backup and every data-folder file for the wrapped key, the password and plain item text.
- **The vault password** is never stored on disk, and the password fields are emptied as soon as a request is sent. It cannot be wiped from memory: JavaScript strings are immutable, so a typed password stays in the app's memory (renderer and main process) until garbage collection reuses it. The same holds for the unlocked keys while the vault is open. Memory is protected only by Windows' process isolation (see "The machine is the root of trust").
- **The idle lock.** After 15 idle minutes a main-process timer drops the data key, the signing key and the decrypted state, even if nothing is clicked.
- **Vault, backup, restore, password change and key rotation** are tested:
  - encryption, wrong password, tampering (ciphertext and authenticated header), weakened KDF, and decompression bombs;
  - backup: the encrypted copy only;
  - restore: needs the password and a valid database, and keeps the previous vault as a `before-restore` copy;
  - password change: the vault is **re-keyed** (see below); data, signing key and sequence are kept;
  - key rotation: requires the password; the new key signs; the old key is retired without its private part;
  - web-vault migration: the existing signing key keeps working, tested with a vault made by the web News Admin itself.

## Password change = re-key (what it protects, and what it cannot)

A password change does **not** just re-wrap the old data key under the new password. Up to commit `f10c8ba` it did, and the old password plus any older copy of the vault then recovered the data key and decrypted every later save, including the wrapped signing key (audit finding HIGH-1, fixed).

Now, on **Change password**:
1. The vault file on disk must open with the current password.
2. A **new random 256-bit data key** is created and wrapped under the new password, with a new salt and IV.
3. The signing private key is **re-wrapped with the new data key** inside WebCrypto. It is unwrapped from the old data key as a short-lived CryptoKey that is passed only to `wrapKey`; its bytes are never exported, returned, logged or written.
   - Key id, public key, creation time and sequence are unchanged, so `trusted-keys.json` stays the same.
4. All vault contents are **re-encrypted** with the new data key.
5. The new file is opened again in memory with the new password, and its signing key is unlocked and self-tested. Only then is the file written, using the same atomic replace. If anything fails, the vault file is not changed, the temporary file `news-admin.vault.tmp` is removed again, and the open session keeps the old key.

**What this guarantees (tested):** the old password plus any older copy cannot decrypt vault files saved after the change, nor unwrap the signing key stored in them. Older copies include backups, `news-admin.vault.prev`, `before-restore` copies and a web vault that was migrated. `password-rekey.test.mjs` proves it with an attacker written independently of the app's code. A positive control shows the attacker *can* read the old copy it holds. The tests cover a chain of changes, a vault made by the 0.2.0 build, and a migrated web vault. The same tests fail against the code before the fix.

**What it cannot do:**
- **Copies made before the change are not changed.** Backups, `.prev` and `before-restore` copies still open with the password that was in use when they were made. They still contain the **same signing key**, because the change keeps it (key id and sequence preserved). Treat every old backup as being as sensitive as the password it was made with.
- **If an old password may have leaked:**
  1. change the password, then
  2. **rotate the signing key** (Vault → Rotate), and
  3. replace the trusted public key on the Worker and in the Sender.

  Only a new signing key is out of reach of old copies.
- **Restoring an older backup brings back that backup's password and data key.** Change the password again afterwards if needed.
- **No automatic migration.** An existing vault is not touched until its owner changes its password in this build. A vault whose password was changed with an earlier build keeps that weakness until its password is changed once more with this build.
- **Same file format.** The format and settings are unchanged, so a re-keyed vault still opens in the 0.2.0 build. This is tested with the 0.2.0 code.

## Electron supply-chain and update risks (read before installing)

- **Large third-party runtime.** Electron bundles Chromium and Node.js, millions of lines of code not written for this project. A vulnerability there can affect the app.
  - Mitigations: offline use, sandbox, no remote content, no network.
  - But the app inherits Chromium's and Node's bugs until it is **rebuilt** on a newer Electron.
- **No auto-update, by design** (`publish: null`, no updater code). Security fixes in Electron reach you only when you rebuild with a newer pinned version and replace the `.exe`.
  - Check Electron's security releases periodically: Electron 45 receives fixes only while it is a supported major.
  - Pinned here: Electron 45.8.2 (Chromium 156.0.8078.159, which carries 17 Chromium security fixes over the 45.8.1 build), electron-builder 26.18.0.
  - The build tooling (electron-builder and its `tar` dependency) has open npm advisories. None of it is in the `.exe` (no npm package is shipped), but it runs on the build machine: build only on a trusted machine from the pinned lock file.
- **Dependencies are pinned.**
  - Versions are fixed in `scripts/make-package.mjs`, and every package's integrity hash is fixed in `lock/package-lock.txt`, a JSON lock stored as `.txt` because the Phase 1 guard allows no extra JSON files.
  - `npm ci` refuses any package whose hash differs.
  - Electron's binary download is checked against Electron's own `checksums.json`.
  - Still, a compromised *published* version of a dependency would be pinned faithfully. The lock protects against later tampering, not against a bad release.
  - Build tools such as electron-builder run with your user's rights at build time.
- **Unsigned executable.**
  - The `.exe` is not code-signed, so Windows SmartScreen will warn, and there is no publisher identity to check.
  - Verify the SHA-256 printed by the build before running a copy you did not build yourself.
  - A code-signing certificate would add publisher verification. It is not used (cost).
- **Portable target.**
  - The portable `.exe` unpacks itself to a temporary folder on each start. Another program running as the same Windows user could tamper with those files while the app runs.
  - ASAR integrity validation covers the app archive, but not every unpacked Chromium file.
  - This is a property of the portable format; an installed (NSIS) build would avoid it but needs installation.
- **The machine is the root of trust.**
  - Malware running as your Windows user while the vault is open can use the app as you can: it could ask it to sign, read the screen, or log keystrokes, including the password.
  - Nothing in this app can defend against that. Keep Windows updated, use a standard (non-admin) account, and lock the vault when not in use.

## Startup diagnostics

The app writes a small local log, `%APPDATA%\StockLens News Admin\vault\news-admin-startup.log` (at most 64 KB; the oldest lines are dropped). It is never sent anywhere.
- **What a line holds:** a UTC timestamp, one event name from a fixed list (start, ready, window-created, window-shown, second-launch-received, single-instance-lock-not-obtained, renderer-gone, window-load-failed, main-process-error, exit, quit, ...), and a few allow-listed fields: versions, Electron's reason words and numeric codes.
- **What it never holds:** passwords, keys, news text, file names, paths or URLs. Every value is reduced to letters, digits and `. _ : -`, at most 40 characters. An error is logged by its class name only. Tests check this on the unpackaged and the packaged app.
- **Exit codes** (the portable `.exe` returns the app's code):

| Code | Meaning |
|---|---|
| 0 | normal quit, or a second launch that brought the running window forward |
| 2 | refused a debugging or security-weakening command-line switch |
| 3 | the window kept failing (more than 3 renderer failures in a minute); the vault was locked |
| 4 | the app's own page could not be loaded |
| 5 | unexpected main-process error; the vault was locked |

- A launch refused for a switch writes no log, so a switch such as `--user-data-dir` cannot make the app write anywhere. Chromium itself may still create that folder, empty, before any app code runs.

## What is NOT claimed

Passing these tests does not make the app "completely secure":
- The tests show that the specific protections above are in place and behave as described, on Linux, unpackaged and as a packaged Linux build with the same configuration.
- **Windows status:**
  - The owner ran the first 0.2.0 build in their own Windows account and reported: the vault opens, DOCX/CSV/XLSX import works, backup and restore work, and a wrong password is refused.
  - The security-testing build from commit `9ec455f` did **not open** in a second Windows account (exit code 0, no window). The cause was not confirmed, and that build had no startup diagnostics.
  - The isolated signing test and every other Windows check are **not done** for any later build. None of the startup fixes has been run on Windows yet.
- See `LIMITATIONS.md` for open risks.
