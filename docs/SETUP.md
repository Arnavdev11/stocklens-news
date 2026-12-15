# Owner setup (manual, after review)

Nothing in this repository is deployed or enabled. These are the steps **you** take, in order, after you have reviewed and merged the code. Each step changes only the new news resources; none touches GetStockLens, its repository, its workflows or its data.

You will never need to paste a token or key into this repository, an issue, a pull request or a chat. The only secret is the Cloudflare deploy token, which goes into a GitHub *environment* secret.

## 1. Cloudflare account and domain

1. Create a **separate** Cloudflare account for news (Free plan) and turn on two-factor authentication.
2. Add a small dedicated domain (about US$10-15 a year) to that account as a Free-plan zone, with its DNS on Cloudflare. Below it is called `<newsdomain>`. Do not use `getstocklens.in` (the deploy tooling refuses it).
3. Turn on billing notifications. Enabling R2 may ask for a payment method even though this use stays inside the free allowance.

## 2. R2 bucket for the public feed

1. R2 → Create bucket `stocklens-news-feed` (automatic location).
2. Settings → Custom domains → connect `feed.<newsdomain>`. Leave the `r2.dev` URL **disabled**.
3. Settings → CORS policy:
   ```json
   [{ "AllowedOrigins": ["https://getstocklens.in", "https://www.getstocklens.in"], "AllowedMethods": ["GET", "HEAD"], "MaxAgeSeconds": 3600 }]
   ```
4. Caching → Cache Rules → create a rule: *Hostname equals `feed.<newsdomain>`* → **Eligible for cache**, Edge TTL **Use cache-control header if present**. (The feed is sent with `Cache-Control: public, max-age=60`.)
5. Do not create any R2 API tokens. The Worker writes through its binding; nothing else needs write access.

## 3. WAF rate-limiting rule (first limit layer)

Security → WAF → Rate limiting rules → create one rule (the Free plan allows one):
- If incoming requests match: *Hostname equals `submit.<newsdomain>`* AND *URI Path starts with `/v1/`*
- Characteristics: IP. Period: 10 seconds. Requests: 10. Action: Block for 10 seconds.

## 4. Cloudflare deploy token

My Profile → API Tokens → Create custom token, named `stocklens-news deploy`:
- Account → **Workers Scripts: Edit** (this account only)
- Zone → **Workers Routes: Edit** (zone `<newsdomain>` only)
- Account → **Account Settings: Read** (Wrangler reads account details)
- TTL: set an end date (for example 90 days) and rotate it. GitHub-hosted runners have changing IP addresses, so IP filtering is not practical for this token.

If the deploy step reports a missing permission, add only the permission it names. The token cannot read or change R2 objects, DNS, WAF or any other account.

## 5. GitHub repository settings (`Arnavdev11/stocklens-news`)

1. Settings → Rules → Rulesets → new branch ruleset for `main`: require a pull request, require the status check `test`, block force pushes and deletions.
2. Settings → Actions → General: workflow permissions **Read repository contents**; require approval for workflows from outside collaborators; if offered, require actions to be pinned to a full commit SHA.
3. Settings → Environments → new environment **`cloudflare-production`**:
   - Required reviewers: you. Deployment branches: `main` only.
   - Secret: `CLOUDFLARE_DEPLOY_TOKEN` (the token from step 4; paste it only into this GitHub form).
   - Variables:
     - `CLOUDFLARE_ACCOUNT_ID` - the news account's ID
     - `NEWS_SUBMIT_HOST` - `submit.<newsdomain>`
     - `NEWS_ZONE` - `<newsdomain>`
     - `NEWS_TRUSTED_KEYS` - the News Admin **public** key list, e.g. `[{"key_id":"k_...","public_key":"MFkw..."}]`
     - `NEWS_MIN_SEQUENCE` - `0` (see RECOVERY.md for when to raise it)

## 6. First deploy - verify-only

Actions → `deploy-worker` → Run workflow on `main`, type `deploy stocklens-news-submit`, leave **publishing unticked**. Approve the environment when asked. The job runs every test, renders and checks the configuration, then deploys.

Check: `https://submit.<newsdomain>/v1/status` shows `"configured":true,"publishing_enabled":false,"state":"ready"`. The Worker has no `workers.dev` address.

## 7. Build your Sender page (on your PC)

```
node sender/build.js --submit-url https://submit.<newsdomain> --trusted-keys trusted-keys.json --out StockLensNewsSender.configured.html
```

`trusted-keys.json` contains the same public key list as `NEWS_TRUSTED_KEYS`. Open the HTML file in your browser: it should show no warning. Use **Check with server only** on a signed edition: the answer should be "publishing is switched off" with the signature verified.

## 8. Turn on publishing (separate approval)

Only when you decide to go live: run `deploy-worker` again with **publishing ticked**. Send one edition and confirm `feed.<newsdomain>/v1/feed.json` contains it.

## What comes next (Phase 2, needs separate approval)

- **News Admin:** import the category-wise Word document, show the preview, sign one edition per action (publish, correction, withdrawal) in the format of docs/FORMAT.md, and save the signed file for the Sender.
- **GetStockLens `#news` page:** read `feed.<newsdomain>/v1/feed.json`, verify every edition against the pinned public key in the browser, and show the six categories with the disclaimer, still behind `NEWS_PUBLIC_DISPLAY_APPROVED`.
