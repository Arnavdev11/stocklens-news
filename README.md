# stocklens-news

Publishing pipeline for GetStockLens **Corporate News & Announcements**: the owner's offline News Admin signs one edition at a time; a Cloudflare Worker verifies it and records it in an atomic ledger; the 30-day feed is served read-only from R2.

**Status: Phase 1 - code, tests and documentation. Not deployed. Publishing is off.** The live GetStockLens website and its repository are not changed by anything here.

## How it works

```
News Admin (PC, offline) --signed edition--> Sender page --HTTPS--> Worker (verify) --> Ledger (Durable Object, atomic)
                                                                                              |
                                                     visitors <-- CDN <-- R2 v1/feed.json <---+
```

- Six categories: Order Wins, Acquisitions, Mergers & JVs, Fundraising, Management Changes, Credit Ratings.
- Wording is preserved exactly. Corrections replace a date's edition; withdrawals remove it; the feed holds the last 30 days.
- No GitHub or Cloudflare credential on the PC. Visitors never call the Worker.

Read next: [Architecture](docs/ARCHITECTURE.md) · [Formats and API](docs/FORMAT.md) · [Cloudflare limits](docs/LIMITS.md) · [Threat model](docs/THREAT-MODEL.md) · [Setup](docs/SETUP.md) · [Recovery](docs/RECOVERY.md) · [Security](SECURITY.md)

## Development

Requirements: Node 22 (`.nvmrc`). For the end-to-end test also Python 3 with `playwright==1.63.0` and Chromium.

```
npm ci
npm test            # format tests, repository guards, Sender build check, Worker tests inside workerd
npm run test:e2e    # real Worker in `wrangler dev --local` + Sender page in headless Chromium (offline)
npm run bench       # CPU cost of the per-request work, compared with the Free plan's 10 ms
```

All tests run offline with throwaway keys generated at run time; no key, token or real news is stored in the repository.

To rebuild the committed, unconfigured Sender page after changing `sender/src` or `shared/`: `npm run build:sender`.
