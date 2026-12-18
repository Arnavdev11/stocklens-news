#!/usr/bin/env bash
# Electron UI tests (Linux): stage the app outside the repository, install the pinned dependencies, and run the Playwright
# tests as an UNPRIVILEGED user so Chromium's OS sandbox is really active (as root Chromium refuses to run sandboxed).
# Needs: root (to switch user and to make chrome-sandbox setuid), xvfb-run.  Usage: news-admin/scripts/test-electron.sh [user]
set -euo pipefail
USER_NAME="${1:-natest}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STAGE="${NEWS_ADMIN_STAGE:-$(cd "$REPO/.." && pwd)/stocklens-news-admin-build}"
id "$USER_NAME" >/dev/null 2>&1 || useradd -m "$USER_NAME"
node "$REPO/news-admin/scripts/stage.mjs" --stage "$STAGE" --install
SANDBOX="$STAGE/node_modules/electron/dist/chrome-sandbox"
chown root:root "$SANDBOX" && chmod 4755 "$SANDBOX"
chmod -R o+rX "$STAGE"; d="$STAGE"; while [ "$d" != "/" ]; do chmod o+x "$d" 2>/dev/null || true; d="$(dirname "$d")"; done
su "$USER_NAME" -s /bin/bash -c "cd '$STAGE' && NODE_OPTIONS= xvfb-run -a node --test --test-concurrency=1 test-electron/ui.test.mjs test-electron/compat.test.mjs test-electron/startup.test.mjs"
