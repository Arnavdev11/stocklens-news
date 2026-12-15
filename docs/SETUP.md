# Owner setup (manual, after review) - free plan, no domain

Nothing in this repository is deployed or enabled. These are the steps **you** take, in order, after you have reviewed and merged the code. None of them touches GetStockLens, its repository, its workflows or its data, and none costs money.

You never paste a token or key into this repository, an issue, a pull request or a chat. There are two Cloudflare tokens, each pasted into exactly one place:

| Token | Lives in | Can do |
|---|---|---|
| Deploy token | GitHub environment secret `CLOUDFLARE_DEPLOY_TOKEN` | deploy Worker code |
| Pages token | Worker secret `CF_PAGES_TOKEN`, set in the Cloudflare dashboard | create/delete deployments of Pages projects in the news account |

## 1. Dedicated Cloudflare account (Free)

1. Create a **separate** Cloudflare account used only for news. Turn on two-factor authentication. No payment method is needed.
2. Workers & Pages → pick your free `workers.dev` subdomain if asked (it becomes `<account-subdomain>`).
3. Note the Account ID (Workers & Pages overview page).

Why separate: a Pages token cannot be limited to one project, so the account must contain only this Worker and this Pages project.

## 2. Pages project for the public feed

1. Workers & Pages → Create → Pages → **Upload assets** (Direct Upload). Project name e.g. `stocklens-news-feed`.
2. Upload the folder `pages-placeholder/` from this repository (it contains only `404.html`). This creates the project with no feed; the ledger treats the resulting 404 as "nothing published yet".
3. Note the production address shown, `https://<name>.pages.dev` (if the name was taken, Cloudflare shows a different one: use what it shows).
4. Do **not** add Functions, a custom domain, or Git integration.

## 3. Pages token (for the Worker)

My Profile → API Tokens → Create custom token `stocklens-news pages`:
- Account → **Cloudflare Pages: Edit** - news account only.
- No other permissions. No IP filter (Workers run on Cloudflare's addresses). Optional end date: if it expires, publishing stops safely (pending) until you set a new one.

Keep the token value for step 6; do not save it anywhere else.

## 4. Deploy token (for GitHub)

My Profile → API Tokens → Create custom token `stocklens-news deploy`:
- Account → **Workers Scripts: Edit** - news account only.
- If the first deploy reports a missing permission (Wrangler sometimes needs Account → Account Settings: Read), add only that.
- Set an end date (e.g. 90 days) and rotate.

## 5. GitHub repository settings (`Arnavdev11/stocklens-news`)

1. Settings → Rules → Rulesets → branch ruleset for `main`: require a pull request, require the status check `test`, block force pushes and deletions.
2. Settings → Actions → General: workflow permissions **Read repository contents**; require approval for outside collaborators; if offered, require actions pinned to a full commit SHA.
3. Settings → Environments → **`cloudflare-production`**: required reviewer = you; deployment branches = `main` only.
   - Secret `CLOUDFLARE_DEPLOY_TOKEN` (step 4).
   - Variables: `CLOUDFLARE_ACCOUNT_ID`; `NEWS_PAGES_PROJECT` (e.g. `stocklens-news-feed`); `NEWS_FEED_URL` (`https://<name>.pages.dev`); `NEWS_TRUSTED_KEYS` (the News Admin **public** key list); `NEWS_MIN_SEQUENCE` = `0`; optionally `NEWS_ALLOWED_ORIGIN` (default `https://getstocklens.in`).

## 6. First deploy - verify-only

1. Actions → `deploy-worker` → Run on `main`, type `deploy stocklens-news-submit`, leave **publishing unticked**, approve the environment.
2. In Cloudflare: Workers & Pages → `stocklens-news-submit` → Settings → Variables and Secrets → add **Secret** `CF_PAGES_TOKEN` = the Pages token (step 3). Secrets survive later deploys.
3. Open `https://stocklens-news-submit.<account-subdomain>.workers.dev/v1/status`: expect `"configured":true,"publishing_enabled":false`.
4. Check: Settings → Domains & Routes shows only the `workers.dev` address and no preview URLs.

## 7. Build your Sender page (on your PC)

```
node sender/build.js --submit-url https://stocklens-news-submit.<account-subdomain>.workers.dev --trusted-keys trusted-keys.json --out StockLensNewsSender.configured.html
```

`trusted-keys.json` = the same public key list as `NEWS_TRUSTED_KEYS`. Open the file in your browser; use **Check with server only** on a signed edition: expect "publishing is switched off" with the signature verified.

## 8. Turn on publishing (separate approval)

Run `deploy-worker` again with **publishing ticked**. Send one edition, then check the public feed as a reader would:

```
node tools/check-feed.mjs https://<name>.pages.dev trusted-keys.json --origin https://getstocklens.in
```

Expect `"ok":true`, one edition, and `"cors_allow_origin":"https://getstocklens.in"`. In the Pages project's Deployments list only one deployment should remain after each publish.

## What comes next (Phase 2, separate approval)

- **News Admin:** Word import, preview, and signing of one edition per action (publish, correction, withdrawal) in the format of docs/FORMAT.md.
- **GetStockLens `#news` page:** read `https://<name>.pages.dev/v1/feed.json`, verify every edition in the browser against the pinned public key (`checkFeed` in `shared/edition.js`), and show the six categories with the disclaimer, still behind `NEWS_PUBLIC_DISPLAY_APPROVED`.
