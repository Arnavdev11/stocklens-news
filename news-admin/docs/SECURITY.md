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
| Development self-test not shipped | excluded from the package; also gated by `!app.isPackaged` | `build-win.mjs` file list; `test-packaged.py` |

## Keys and secrets

- **No private key in plaintext, anywhere.**
  - The ECDSA P-256 key is generated and **immediately wrapped** with the vault's current data key; only the wrapped bytes exist, inside the encrypted vault.
  - While the vault is open it is unwrapped as a **non-extractable, sign-only** CryptoKey. Exporting it fails (tested), and a self-test signature proves it matches its public key.
  - Key rotation deletes the old wrapped private key; the old public key is kept as "retired".
- **Never exposed through IPC, logs, exports or errors.**
  - Replies carry only public data: key id, public key, items, editions.
  - Errors shown come only from the app's own error classes. Anything else becomes "Something went wrong; nothing was changed."
  - Logs carry only the channel name and the error class, and only in development builds.
  - `handlers.test.mjs` checks every reply, error, log line, the trusted-keys export, the backup and every data-folder file for the wrapped key, the password and plain item text.
- **The vault password** is never stored, and fields are cleared after use. After 15 idle minutes a main-process timer drops the data key, the signing key and the decrypted state, even if nothing is clicked.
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
5. The new file is opened again in memory with the new password, and its signing key is unlocked and self-tested. Only then is the file written, using the same atomic replace. If anything fails, the vault file is not changed and the open session keeps the old key. (A write that fails after its first step can leave `news-admin.vault.tmp`, encrypted under the new password; the next save removes it.)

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
  - Pinned here: Electron 45.8.1, electron-builder 26.18.0.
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

## What is NOT claimed

Passing these tests does not make the app "completely secure":
- The tests show that the specific protections above are in place and behave as described, on Linux and on the packaged Linux build.
- The Windows `.exe` itself was **built and its fuses and file list checked, but not run** here. The Windows smoke test (`WINDOWS-SMOKE-TEST.md`) is the first run on Windows.
- See `LIMITATIONS.md` for open risks.
