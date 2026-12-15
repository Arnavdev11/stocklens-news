# Recovery

Check the state first: the Sender's "Check status" button, or `GET https://stocklens-news-submit.<account-subdomain>.workers.dev/v1/status`. To see the public feed as a reader does: `node tools/check-feed.mjs https://<name>.pages.dev trusted-keys.json`.

## A submission timed out or returned 500

The outcome is unknown. Check status, then **send the same file again**. If it was accepted the first time, the answer is `already_accepted` and nothing changes. Never re-sign to "retry": a new signature means a new sequence and a new edition.

## `pending: true` / `last_error` set

The ledger accepted the edition but could not deploy it to Pages. The previous deployment is still live. Retries run automatically (1, 5, 15, 60 minutes, then hourly).
- `HTTP 401/403` in the error: the Worker secret `CF_PAGES_TOKEN` is missing, expired or lacks "Cloudflare Pages: Edit". Create a new Pages token and replace the secret in the dashboard (Worker → Settings → Variables and Secrets). The next retry publishes.
- `HTTP 404` on "read project": `PAGES_PROJECT` or `CF_ACCOUNT_ID` is wrong; fix the GitHub variable and redeploy.
- "deployment budget": 450 deployments this month; publishing resumes on the 1st (UTC). Visitors keep seeing the current feed.

## `rate_limiter_unavailable`

The Worker's rate-limit binding is missing or failing, so the Worker refuses everything (by design). Redeploy from `main` (the binding is in `worker/wrangler.toml`); if it persists, check Cloudflare's status page.

## `warning: ... changed outside the ledger`

Someone or something created a deployment in the Pages project (dashboard upload, another token). The ledger replaced it with its own state and deleted it. Find out who could: review account members and audit logs, and rotate the Pages and deploy tokens.

## `superseded_deployments_pending_deletion` > 0

An old deployment could not be deleted yet; it still serves the old (signed) files at its own deployment address, not at the main `pages.dev` address. The alarm retries every 15 minutes. If it persists, delete it in the dashboard (Pages project → Deployments).

## `state: recovering`

The ledger's storage was empty and it is rebuilding from the live `pages.dev` feed, verifying every edition's signature a few at a time (continued automatically about once a second). Submissions are refused until it finishes, usually within a minute.

## `state: unavailable` - "the live feed did not verify"

The ledger is empty and the live feed contains something that does not verify against the trusted keys, or the site answered with something other than the feed or a 404. **Do not change the trusted keys to make it pass.** To start again:

1. In the Pages project, upload `pages-placeholder/` as a new production deployment (visitors see no news until step 4), and delete the other deployments.
2. Set `NEWS_MIN_SEQUENCE` (GitHub environment variable) **above every sequence ever signed** - e.g. the current time in milliseconds - and redeploy, so old signed editions can never be replayed into the new ledger.
3. The empty ledger starts fresh on the next request (it sees the 404).
4. In News Admin, re-sign and send the editions that should be visible.

## Lost or compromised signing key

1. Redeploy with publishing unticked (verify-only).
2. Create a new key in News Admin; set `NEWS_TRUSTED_KEYS` to the new public key only; raise `NEWS_MIN_SEQUENCE` above every sequence the old key could have signed; redeploy.
3. Readers pinned to the new key reject old-key editions; re-sign and send the editions that should stay. Rebuild the Sender page with the new key list.
4. Turn publishing back on.

## Leaked Pages token

Delete it in Cloudflare (My Profile → API Tokens), create a new one, replace the Worker secret. Then check the Pages project's Deployments list: anything not made by the ledger is replaced at the next publish (or upload `pages-placeholder/` and re-send). Readers still reject any edition not signed by the pinned key.

## Roll back a Worker deploy

`npx wrangler rollback` (or the dashboard's Deployments tab). The ledger's data and the Pages feed are not affected by code rollbacks.

## Emergency stop

Fastest: in the dashboard set the Worker variable `PUBLISHING_ENABLED` to `false` (or disable the `workers.dev` address). Visitors keep seeing the current feed. To hide all news, upload `pages-placeholder/` as the Pages production deployment and delete the others; the GetStockLens page treats a missing feed as "no news".
