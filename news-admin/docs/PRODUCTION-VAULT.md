# Creating the genuine Production Vault

This is done **once**, by the owner, by hand. Nobody else (and no AI assistant) creates, opens or holds the production vault or
its password. The result is one public file, `trusted-keys.json`, whose content goes into the GitHub variable `NEWS_TRUSTED_KEYS`.

**Never** use anything from a test kit: not `NewsAdmin-TEST-vault.vault`, not `EXPECTED-trusted-keys.json`, not any
`TEST-ONLY-trusted-keys.json`, not the web News Admin's Edge-test vault. The deploy check refuses every known test key
(`tools/known-test-keys.mjs`), and so does the website's trust check. Never type a key by hand or "make up" a key list.

## Before you start (all must be true)

1. **The production build is verified.** You have the News Admin `.exe` built from a reviewed commit, and its SHA-256 matches
   the published `SHA256SUMS` (PowerShell: `Get-FileHash .\StockLensNewsAdmin-...exe -Algorithm SHA256`). Ideally it is
   Authenticode-signed (see `WINDOWS-SIGNING.md`); if it is not, you accept that risk knowingly and run it only as in step 2.
2. **It has passed the isolated tests** (`WINDOWS-SMOKE-TEST.md`, `ISOLATED-SIGNING-TEST.md`) on Windows, in Windows Sandbox
   or a virtual machine, with the TEST kit. Those tests are not done yet.
3. **A clean place to run it.** NOT your everyday Windows account (banking, trading, personal work). Use one of:
   - a separate, dedicated **standard (non-administrator)** Windows account used only for News Admin, or
   - a dedicated virtual machine or PC used only for News Admin.
   It must not contain a News Admin vault already: if the app opens on "Vault locked" instead of "Start", stop: that account
   already holds a vault (for example the TEST vault). Use a different account; do not delete anything.
   Windows Sandbox is **not** suitable for the production vault: everything in it is erased when it closes.
4. **A password manager or a written sheet kept offline** ready for the vault password.

## Steps

1. **Copy the verified `.exe`** into the dedicated account (for example `C:\Users\<news account>\NewsAdmin\`) and check the
   SHA-256 again there. Do not change any Windows security setting. If SmartScreen or Defender warns, stop and compare the hash;
   continue only if it matches the published build exactly.
2. **Start News Admin.** The status line must say **"No vault yet"** and show the **Start** screen.
3. **Create a new vault** (the "Create a new vault" box; never "Migrate" or "Restore" for production):
   - choose a NEW password: at least 12 characters (16+ recommended, for example 4-5 random words); used nowhere else;
   - type it twice and click **Create vault and signing key**.
4. **Save the password immediately** in your password manager (entry name e.g. "StockLens News Admin - PRODUCTION vault"),
   or on paper stored safely offline. There is no recovery: a lost password means a new vault, a new key and a key change
   on the Worker and the website.
5. **Check the key.** The status line shows `Vault open - signing key k_...`. It must **not** say "TEST KEY". Write down the key id.
6. **Make an encrypted backup:** Vault tab > **Save encrypted backup...**, to a USB drive kept offline (and one more copy in a
   second place). The backup opens only with the same password. Never upload the vault or a backup anywhere.
7. **Export the public key list:** Vault tab > **Save trusted-keys.json...**. The suggested name must be `trusted-keys.json`
   (a build that offers `TEST-ONLY-trusted-keys.json` has a TEST vault open: stop). Open it in Notepad: it must be ONE line like
   `[{"key_id":"k_...","public_key":"MFkw..."}]` with your key id and nothing else (no password, no "private", no other fields).
8. **Configure GitHub** (in a browser, from any computer: the file is public and safe to copy):
   repository `Arnavdev11/stocklens-news` > Settings > Environments > `cloudflare-production` > Environment variables >
   `NEWS_TRUSTED_KEYS` > Edit > paste the **exact one-line content** of `trusted-keys.json` > Save. (If the variable is defined
   under Settings > Secrets and variables > Actions > Variables instead, edit it there; keep only one definition.)
   `NEWS_TRUSTED_KEYS` is a **variable** (public), not a secret. The Cloudflare account ID belongs in `CLOUDFLARE_ACCOUNT_ID`.
9. **Lock** the vault and close News Admin.

Deploying the Worker, building the website trust file (`news_feed_trust.json`) and opening the public display gate are
separate, later steps, each with its own approval.
