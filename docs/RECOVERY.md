# Recovery

Check the state first: the Sender's "Check status" button, or `GET https://submit.<newsdomain>/v1/status`.

## A submission timed out or returned 500

The outcome is unknown. Check status, then **send the same file again**. If it was accepted the first time, the answer is `already_accepted` and nothing changes. Never re-sign to "retry": a new signature means a new sequence and a new edition.

## `pending: true` / `last_error` set

The ledger accepted the edition but could not write `feed.json`. The previous feed is still live. Retries run automatically (1, 5, 15, 60 minutes, then hourly). If R2 is down for long, nothing else is needed; when it returns, the next retry publishes. If `last_error` mentions the size limit, the 30-day feed would exceed 4 MiB: withdraw some editions.

## `warning: feed object was changed outside the ledger`

Someone or something wrote `v1/feed.json` directly (dashboard, API token, another Worker). The ledger has already replaced it with its own state. Find out who could write to the bucket: rotate the Cloudflare API tokens and review account members and audit logs.

## `state: recovering`

The ledger's storage was empty (for example the Durable Object was deleted) and it is rebuilding itself from the live `feed.json`, verifying every edition's signature, 2 per invocation (continued automatically about once a second). Submissions are refused until it finishes, usually within a minute.

## `state: unavailable` - "the live feed did not verify"

The ledger is empty and `feed.json` contains something that does not verify against the trusted keys. **Do not change the trusted keys to make it pass.** The feed was tampered with or written by an untrusted key. To start again:

1. In R2, delete or rename `v1/feed.json` (visitors will see no news until step 4).
2. Set `NEWS_MIN_SEQUENCE` (GitHub environment variable) to a number **above every sequence ever signed**, e.g. the current time in milliseconds, and redeploy. This keeps any old signed edition from being replayed into the new ledger.
3. The empty ledger starts fresh on the next request.
4. In News Admin, re-sign and send the editions that should be visible (they get new, higher sequences).

## Lost or compromised signing key

1. Redeploy with `NEWS_PUBLISHING=false` immediately (verify-only).
2. In News Admin create a new key; replace `NEWS_TRUSTED_KEYS` with the new public key only; raise `NEWS_MIN_SEQUENCE` above every sequence the old key could have signed; redeploy.
3. Editions in `feed.json` signed by the old key no longer verify for readers that pin the new key; re-sign the editions that should stay visible and send them. Rebuild the Sender page with the new key list (`node sender/build.js ...`).
4. Turn publishing back on.

## Roll back a Worker deploy

`npx wrangler rollback` (or the dashboard's Deployments tab) restores the previous version. The ledger's data and `feed.json` are not affected by code rollbacks.

## Emergency stop

Fastest: in the Cloudflare dashboard, set the Worker variable `PUBLISHING_ENABLED` to `false`, or disable the route. Visitors keep seeing the current feed. To hide all news from visitors, delete `v1/feed.json` (the GetStockLens page treats a missing feed as "no news").
