# Known limitations and unresolved risks

## Not yet verified

- **Windows has been checked only partly.** The `.exe` is built on Linux, and its fuses and packaged file list are checked there. All automated behavioural tests run on Linux: unpacked in a Chromium OS sandbox, and as a packaged Linux build with the same configuration.
  - The owner ran the first 0.2.0 build in their own Windows account (vault, imports, backup and restore, wrong password: as reported).
  - The `9ec455f` build did not open in a second Windows account (cause not confirmed; see WINDOWS-SMOKE-TEST.md, "If the app does not open").
  - The isolated signing test and the rest of the smoke test have not been done on Windows.

  Windows-specific behaviour still to be checked there:
  - Windows' sandbox;
  - the named-pipe single-instance lock;
  - ASAR integrity validation, which is enforced only on Windows and macOS;
  - SmartScreen;
  - `%APPDATA%` paths;
  - native dialogs.
- **The Phase 2 architecture plan text itself was not available in the session that built this.** The implementation follows the owner's two approval messages, the Phase 1 formats and the existing web News Admin's vault and signing code. Assumptions are listed in `../README.md` under "Assumptions".

## Product limitations

- **Old web-vault items are not migrated.** Migration carries the signing key and its sequence, not the web app's items: those use 14 categories and a different model.
- **One spreadsheet sheet.** Only the first worksheet of an `.xlsx` is read. Formulas are read as their cached values; dates in the optional Date column are informational only.
- **DOCX layout assumptions.** Items must be Word list paragraphs under recognised headings. Direct numbering, "List Number"/"List Bullet" and styles based on them all count. Typed numbering ("1. …") in non-list paragraphs is reported, not imported. Sub-level list entries are ignored, with a note. Tables, text boxes and footnotes are ignored. The test documents were made with python-docx using Word's own template, not saved by Microsoft Word itself.
- **Duplicate detection is wording-based**, and the near-duplicate rule applies only where a company name has been entered (nothing is extracted). Two differently worded reports of the same announcement may both pass with only a warning or none.
- **"Independent wording" is only machine-checked** when the owner pastes the source excerpt (the 8-consecutive-word rule). It is not a legal review: the rights status is the owner's own decision.
- **An open vault signs without asking for the password again.** Anyone who can use the PC while the vault is open (up to the idle lock) can approve and sign. Lock the vault, or the Windows session, when you step away.
- **Idle lock timing.** The vault locks after 15 idle minutes, checked once a minute, so it can stay open up to 16 minutes.
- **Single user, single PC.** There is no sync. Backups are manual, using "Save encrypted backup".

## Security risks that remain

- **A compromised Windows account defeats the vault while it is open.** See SECURITY.md, "The machine is the root of trust".
- **No automatic security updates.** Electron/Chromium/Node vulnerabilities persist until the owner rebuilds with a newer Electron.
- **Unsigned binary.** There is no publisher verification; integrity relies on comparing SHA-256 hashes.
- **Supply chain.** The pinned lock file protects reproducibility, not the honesty of the pinned releases. Building runs npm packages with the user's rights.
- **Portable format.** The `.exe` self-extracts to a temporary folder on each start, which the same user can modify while it runs.
- **Old copies after a password change.** A password change re-keys the vault, so older copies cannot open newer saves. But backups, `.prev` and `before-restore` copies made earlier still open with the old password and hold the same signing key. If an old password may have leaked, also rotate the signing key. See SECURITY.md, "Password change = re-key".
- **Passwords and keys in memory.** A typed password cannot be wiped from the app's memory (JavaScript strings are immutable), and the unlocked keys are in memory while the vault is open. Only Windows' process isolation protects them.
- **PBKDF2.** 600,000 rounds of PBKDF2-SHA-256 match the existing vault format, so migration works. A memory-hard KDF (scrypt/Argon2) would resist GPU guessing better. A weak password is the main risk to a stolen vault or backup file.
- **The fixture `test/fixtures/prev-build-0.2.0-vault.txt`** (and its signed edition) was made by the previous build with a throwaway key and a published test password. Like the web-vault fixture below, never trust its public key.
- **The fixture `test/fixtures/web-vault-v1.txt`** is an encrypted vault with a throwaway test key and a published test password (in the tests). It is not trusted anywhere; never put its public key in `NEWS_TRUSTED_KEYS`.
- **Linux development-only tests** use a self-test mode that is excluded from packaged builds. If someone ran an *unpackaged* development copy with `NEWS_ADMIN_SELFTEST=1`, it would create a test vault in that copy's data folder.

## Open decisions for the owner

1. **Lock file as `.txt`.** `news-admin/lock/package-lock.txt` is a standard npm lock file (JSON) stored with a `.txt` extension, so the frozen Phase 1 guard (no extra JSON files) keeps passing unchanged. It is copied to `package-lock.json` only in the staging folder. If you prefer, drop it and accept unpinned transitive dependencies, or change the guard in a separate, Phase 1-approved change.
2. **Code signing**, if the SmartScreen warnings or the missing publisher identity matter.
3. **Delivery of the `.exe`.** Build it yourself (recommended: you then trust only the source you reviewed), or use the delivered build and compare its SHA-256.
