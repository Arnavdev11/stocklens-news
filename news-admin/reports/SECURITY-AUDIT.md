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
| Vault encryption, backup, restoration and key rotation tested | Met | `core.test.mjs`, `handlers.test.mjs`, UI test 3 |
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

## Residual risks (accepted or for the owner to decide)

See docs/LIMITATIONS.md. Main points:
- the machine is the root of trust while the vault is open;
- no auto-update: Electron fixes need a manual rebuild;
- unsigned `.exe`;
- the pinned lock protects against later tampering, not against a bad release;
- portable self-extraction to a temporary folder;
- PBKDF2 kept for compatibility with the existing vault;
- the Windows binary was built and inspected but not executed here.
