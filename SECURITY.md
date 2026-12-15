# Security

## Reporting

Please report security problems privately through GitHub's "Report a vulnerability" (Security tab) rather than in a public issue.

## What this repository contains

Source code, tests and documentation only. It must never contain: the News Admin vault, any private or exported key, Cloudflare tokens (the Pages token is a Worker secret set in the Cloudflare dashboard; the deploy token is a GitHub environment secret), GitHub tokens, or real unpublished news. `tests/repo.test.js` fails the build if key material, tokens, unexpected JSON files or invisible control characters are committed.

## Security properties

- Only editions signed by a pinned News Admin public key are accepted; the signature is checked by the Worker, again by the ledger, and again by every reader.
- Replay protection is atomic (one SQLite transaction in one Durable Object); sequences only increase.
- The submit endpoint needs no credentials; the owner's PC stores no publishing credential.
- Size, type, encoding, rate and quota limits apply before any state change; rate limiting fails closed.
- A failure never replaces the live feed with anything but a complete, newer, valid snapshot; superseded deployments are deleted.
- Submissions (`workers.dev`) and public reads (`pages.dev`, static) are separate; reads never run the Worker.
- The committed configuration is inert (no trusted key, publishing off, Pages settings empty, no preview URLs).
- Workflows use read-only tokens and SHA-pinned actions; deployment is manual and approval-gated.

See docs/THREAT-MODEL.md for the full analysis and docs/RECOVERY.md for incident steps.
