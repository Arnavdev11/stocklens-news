# Isolated test: offline signing + Phase 1 Sender verification (Windows)

This test uses **only fictional data**, in a **separate, disposable** environment. Your real vault, its backup and its 11 draft items are never opened, approved, signed or changed. Nothing is sent anywhere.

## Why a separate Windows user (the safest way)

- News Admin always keeps its vault in the **signed-in Windows user's** folder: `%APPDATA%\StockLens News Admin\vault`. The `.exe` deliberately refuses to start with a different data folder (`--user-data-dir` is blocked), so inside your own account any test would use your **real** vault.
- A second local Windows user has its own `%APPDATA%`, so the test vault is created there, and standard Windows file permissions keep the test account out of your profile.
- No code change is needed. You use the same verified `.exe`, so you are testing exactly what you will use.
- Alternative: **Windows Sandbox** (Windows 11/10 Pro, Enterprise or Education) gives the same isolation and is deleted when closed (see the end of this guide).

## Test kit (`NewsAdminTestKit.zip`)

| File | What it is |
|---|---|
| `NewsAdmin-TEST-vault.vault` | Encrypted, **empty** test vault with a throwaway signing key `k_ff67c915e6b1ec5a`. Password: `TEST-ONLY fictional vault 2026` (test only) |
| `TEST-items.csv` | 3 fictional items ("TEST Alpha/Beta/Gamma Fictional … (fictional)") |
| `EXPECTED-trusted-keys.json` | The test vault's **public** key, for comparison |
| `Sender-TEST-key.html` | The unchanged Phase 1 Sender, built to trust **only** the test key. Submit address `http://127.0.0.1:9`: this computer, a port where nothing listens, so it can never reach the internet |
| `Sender-WRONG-key.html` | The same Sender, trusting only an unrelated key `k_4454734b0af33266` (must reject) |
| `README-TEST.txt` | Password, key ids and SHA-256 of every kit file |
| `screenshots\01…13.png` | The expected screens, from a rehearsal of this exact procedure |

Never put the test keys in `NEWS_TRUSTED_KEYS`, and never use this kit in your own Windows account.

---

## Part 0 - in YOUR normal account (preparation; nothing is changed)

**0.1** Open News Admin, open your vault, Vault tab → **Check vault files**. Write down `news-admin.vault`'s **Last saved** time and **Password-lock ID**. Close News Admin (close the window).

**0.2** Unzip `NewsAdminTestKit.zip` to `C:\Users\Public\NewsAdminTestKit`. Copy the `.exe` under test (for example `StockLensNewsAdmin-0.2.0-<commit>-portable-x64.exe`) into the same folder. (The Public folder is readable by both accounts; everything in it is fictional or public.)

**0.3** *Optional:* in PowerShell, `Get-FileHash C:\Users\Public\NewsAdminTestKit\* -Algorithm SHA256`. Compare with `README-TEST.txt` and with the `.exe` hash you already verified.

**0.4** Create the test user. This needs administrator rights once.
1. Go to Settings → Accounts → Other users → **Add account** → "I don't have this person's sign-in information" → "Add a user without a Microsoft account".
2. Name it `NewsAdminTest` and give it a password. Leave it as a **Standard** user.

## Part 1 - switch to the test user

**1.1** Start → your profile picture → **NewsAdminTest** (Switch user) and sign in. The first sign-in takes a minute.

**1.2** Open File Explorer, go to `C:\Users\Public\NewsAdminTestKit`, and **copy the folder to this account's Desktop**. Inside `Desktop\NewsAdminTestKit` create a folder named `out`.

**1.3** Press Win+R, type `%APPDATA%`, press Enter. There must be **no** `StockLens News Admin` folder here. This confirms a fresh, separate data folder.

## Part 2 - restore the disposable test vault

**2.1** Double-click the `.exe` in `Desktop\NewsAdminTestKit`. If SmartScreen appears: More info → Run anyway. If nothing appears within 15 seconds, stop and follow WINDOWS-SMOKE-TEST.md, "If the app does not open"; record this test as SKIPPED, not passed.
*Expected: the **Start** screen with three choices, as in `screenshots\01-start-screen.png`.* If you see "Open the vault" instead, stop: you are in the wrong account.

**2.2** In **Restore a backup**, type the password `TEST-ONLY fictional vault 2026`, click **Choose backup file…**, and pick `Desktop\NewsAdminTestKit\NewsAdmin-TEST-vault.vault`.
*Expected (`02-test-vault-restored.png`):*
- a green "Restored from NewsAdmin-TEST-vault.vault";
- a status line "Vault open - signing key **k_ff67c915e6b1ec5a** - 0 items".

**Stop if the key id is different.**

## Part 3 - import fictional items

**3.1** Go to the **Import** tab. Set **Edition date** to today and **Category** to **Order Wins**. Click **Choose spreadsheet…** and pick `TEST-items.csv`.
*Expected (`03-csv-imported.png`):*
- "3 item(s) imported as drafts… in "Order Wins". 0 held back."
- under Notes, a line saying one row's Category differs and the batch category was used.

## Part 4 - rights checks and approval

**4.1** Click **Review these items**. You see three cards:
1. TEST Alpha Fictional Rail Ltd…
2. TEST Beta Fictional Power Ltd…
3. TEST Gamma Fictional Bank Ltd…

**4.2** On card 1 (Alpha), click **Approve** without changing anything.
*Expected (`04-approve-refused-needs-check.png`): red "Cannot approve: Rights status is "needs-check"…".*

**4.3** On card 1, set **Rights** to `own-wording` and click **Approve**. *Expected: green "Approved."; the card shows **approved**.*

**4.4** On card 2 (Beta), set **Rights** to `public-filing` and click **Approve**. *Expected: Approved; a yellow note "A public filing is not permission to republish…".*

**4.5** On card 3 (Gamma), set **Rights** to `not-cleared` and click **Approve**.
*Expected (`05-review-2-approved-1-not-cleared.png`): red "Cannot approve: Rights status is "not-cleared"…". Gamma stays a draft and will not be signed.*

## Part 5 - Edition Preview

**5.1** Go to the **Edition** tab. Set **Edition date** to today and click **Preview**.
*Expected (`06-edition-preview.png`):*
- Order Wins **2**, all other categories 0;
- the Alpha and Beta texts listed;
- **Signing key k_ff67c915e6b1ec5a**;
- a **Next sequence** number;
- "Already signed for this date: nothing";
- **Sign and save edition file…** greyed out until the box is ticked.

## Part 6 - sign and export edition 1

**6.1** Tick "I have checked these items…" and click **Sign and save edition file…**. In the Save dialog go to `Desktop\NewsAdminTestKit\out`, name the file `TEST-edition-1.json`, and click Save.
*Expected (`07-signed-edition-1.png`): green "Signed edition **<number>** (2 items) saved as TEST-edition-1.json…". Write the number down as **S1**.*

## Part 7 - sequence increment (correction)

**7.1** Go to **Review** and click **Refresh**. On the Beta card click **Un-approve**, then **Reject**.

**7.2** Go to **Edition** and click **Preview**.
*Expected (`08-preview-correction-replace-warning.png`):*
- 1 item (Alpha);
- the warning "An edition for <today> was already signed (sequence S1); this one will REPLACE it…";
- **Next sequence** greater than S1.

**7.3** Tick the box, click **Sign and save edition file…**, and save as `out\TEST-edition-2.json`. *Expected: "Signed edition **S2** (1 items)…", with S2 > S1.*

**7.4** Go to the **History** tab.
*Expected (`09-history-two-sequences.png`): two **publish** rows for today, S1 and S2 (S2 greater), both key k_ff67c915e6b1ec5a.*

## Part 8 - public-only trusted-keys.json

**8.1** Go to the **Vault** tab and click **Save trusted-keys.json…**. Because this is the TEST vault, the app offers the name `TEST-ONLY-trusted-keys.json` (builds from commit 12c8838 and earlier offer `trusted-keys.json`; either is fine for this test). Save it as `out\TEST-ONLY-trusted-keys.json`.
*Expected (`10-trusted-keys-exported.png`): "Saved TEST-ONLY-trusted-keys.json (public keys only)." The status line also shows "TEST KEY: never use for real news".*

**8.2** Open `out\TEST-ONLY-trusted-keys.json` in Notepad. It must contain **only** one entry with `key_id` `k_ff67c915e6b1ec5a` and `public_key` `MFkw…`. There is no password, no private key and no other field.

**8.3** In Command Prompt, run:

```
fc /b "%USERPROFILE%\Desktop\NewsAdminTestKit\out\TEST-ONLY-trusted-keys.json" "%USERPROFILE%\Desktop\NewsAdminTestKit\EXPECTED-trusted-keys.json"
```

*Expected: "FC: no differences encountered".* This proves the Sender below was built for exactly this vault's public key.

**8.4** Close News Admin.

## Part 9 - Phase 1 Sender: signature verified locally

**9.1** Double-click `Desktop\NewsAdminTestKit\Sender-TEST-key.html`; it opens in Edge or Chrome. Check the footer:
- `Submit address: http://127.0.0.1:9`
- `Trusted signing keys: k_ff67c915e6b1ec5a`

**9.2** Click **Choose File** and pick `out\TEST-edition-2.json`.
*Expected (`11-sender-verified-locally.png`):*
- green "**Signature verified locally with trusted key k_ff67c915e6b1ec5a.**";
- the preview shows Action Publish, today's date, 1 item, Sequence S2, and the Alpha text under ORDER WINS.

**9.3** Also choose `out\TEST-edition-1.json`. *Expected: "Signature verified locally…" with 2 items and Sequence S1.*

**Do NOT tick the box and do NOT press "Send for publishing", "Check with server only" or "Check status".** The address is a placeholder on this computer only.

## Part 10 - tampered file is rejected

**10.1** In File Explorer, copy `out\TEST-edition-2.json` and rename the copy `TEST-edition-tampered.json`.

**10.2** Right-click it → Open with → Notepad. Press Ctrl+H, replace `100 Cr` with `900 Cr`, then File → Save.

**10.3** In the Sender (`Sender-TEST-key.html`), choose `out\TEST-edition-tampered.json`.
*Expected (`12-sender-tampered-rejected.png`):*
- red "**The signature does NOT match a trusted News Admin key. Do not send this file.**";
- a line "payload_sha256: does not match the payload";
- the preview and Send sections are not shown.

## Part 11 - incorrect trusted key is rejected

**11.1** Open `Sender-WRONG-key.html`. The footer shows `Trusted signing keys: k_4454734b0af33266`.

**11.2** Choose `out\TEST-edition-2.json`, the genuine file.
*Expected (`13-sender-wrong-key-rejected.png`): red "**The signature does NOT match a trusted News Admin key…**" with "key_id: k_ff67c915e6b1ec5a is not a trusted signing key"; no Send section.*

## Part 12 - finish and confirm your real vault is untouched

**12.1** Close the browser. Sign out of NewsAdminTest (Start → profile → Sign out).

**12.2** Sign in to your own account. Open News Admin. On the "Open the vault" screen click **Check vault files**.
*Expected: `news-admin.vault` shows the **same Last saved time and Password-lock ID** you wrote down in 0.1.* Then open your vault: still **11 items, 0 approved, 0 signed editions**, same key id as before.

**12.3** *Optional cleanup:* Settings → Accounts → Other users → NewsAdminTest → **Remove** → "Delete account and data". This deletes the test vault and the test files. You can also delete `C:\Users\Public\NewsAdminTestKit`.

## Notes

- Signed editions can be checked by the Sender only within **72 hours** of signing (Phase 1 rule). After that, the Sender reports a time problem rather than "verified"; sign a new test edition.
- To watch the network while testing, open Resource Monitor (`resmon`) → Network in the test account: News Admin has no TCP connections or listening ports. The Sender page makes no network requests unless a Send/Check button is pressed, and even then only to `127.0.0.1:9`.

## Alternative: Windows Sandbox instead of a second user

1. Turn Windows features on or off → tick **Windows Sandbox** → restart.
2. Start "Windows Sandbox", then copy `C:\Users\Public\NewsAdminTestKit` (with the `.exe`) and paste it onto the sandbox desktop.
3. Do Parts 1.2 to 11 inside the sandbox. Closing the sandbox discards everything.
4. Then do 12.2 in your own account.
