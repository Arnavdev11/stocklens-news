# Windows release: signing, SmartScreen/Defender, and safe testing

Status (checked 2026-12-18): every News Admin build so far is **UNSIGNED**. The outer portable launcher (PE32) and the inner
app (PE32+) both have an empty Authenticode certificate table. Windows launch and signing tests have **not** been performed
(recorded as SKIPPED); the 9ec455f build did not open in the NewsAdminTest account, and the 12c8838 startup diagnostics
meant to explain that are untested on Windows.

## What to expect from Windows

- **SmartScreen** ("Windows protected your PC", "unknown publisher") is likely for an unsigned, newly built, rarely
  downloaded `.exe`. Code signing does not remove it immediately either: since 2024 EV certificates no longer give instant
  reputation; signed files build reputation over time (per file, publisher and certificate).
- **Microsoft Defender** may scan or occasionally flag a new NSIS-packed portable app. A detection must be investigated (hash,
  Defender details, upload to Microsoft for analysis), never bypassed.
- Do **not** disable SmartScreen, Defender, Smart App Control or any other Windows protection, and do not add exclusions,
  to make the app run. If Windows blocks the file, stop and verify the hash against the published `SHA256SUMS`.

## What a trustworthy release needs

1. A build from a **reviewed, pushed commit** (not a local-only branch), reproducible with `scripts/build-win.mjs`, with its
   SHA-256 published next to it (`SHA256SUMS`) and the commit hash in `BUILD-INFO.txt`.
2. **Authenticode signing** of both the inner app and the outer launcher with a publicly trusted code-signing certificate,
   plus an RFC 3161 timestamp. Options:
   - *Azure Artifact Signing* (formerly Trusted Signing): individuals only in the USA/Canada; organisations only in listed
     countries. Not available to an individual in India at the time of writing.
   - An **OV code-signing certificate** from a public CA (key on a hardware token or the CA's cloud signing service, as CA
     rules require). This is the practical route for an individual outside the USA/Canada.
   - EV is not needed for SmartScreen any more.
3. Verification of the signed files on Windows: `Get-AuthenticodeSignature .\file.exe` shows `Valid` and the expected publisher.
4. The Windows smoke test and the isolated signing test passed **on Windows**, in an isolated environment (below).

## Safe isolated testing (never in the everyday account)

The everyday Windows account (banking, trading, personal work) must never run the test kit or any unverified `.exe`.

- **Windows Sandbox** (Windows 10/11 Pro, Enterprise or Education; not Home; hardware virtualisation on): best for the TEST
  kit. Copy the kit into the sandbox, run the tests, close the sandbox; everything inside is discarded.
- **A virtual machine** (Hyper-V on Pro, or a free desktop hypervisor on Home) with a fresh Windows install and no personal
  accounts or files: suitable for the TEST kit, and (kept, not discarded) for the production vault.
- **A separate standard (non-administrator) Windows account**: weaker isolation than a VM (same machine, same disk), but
  acceptable for running the *verified* production build; not for unverified test builds.

The production vault (see `PRODUCTION-VAULT.md`) needs a place that persists: a dedicated VM, PC or standard account, never
Windows Sandbox.
