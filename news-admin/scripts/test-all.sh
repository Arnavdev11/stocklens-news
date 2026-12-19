#!/usr/bin/env bash
# Runs every News Admin test, in order, and the frozen Phase 1 suite (to show it still passes with news-admin/ present).
# Linux, as root (the Electron tests switch to an unprivileged user so the OS sandbox is active). Needs: Node 22, xvfb-run,
# strace, unshare, Python 3. Usage: news-admin/scripts/test-all.sh
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STAGE="${NEWS_ADMIN_STAGE:-$(cd "$REPO/.." && pwd)/stocklens-news-admin-build}"
cd "$REPO"
echo "== Node $(node --version) / npm $(npm --version)"
echo "== 1. News Admin unit, IPC and static tests (node --test)"
node --test news-admin/test/*.test.mjs
echo "== 2. Electron UI tests (unprivileged user, OS sandbox on)"
bash news-admin/scripts/test-electron.sh
echo "== 3. OS-level network test (strace + empty network namespace)"
python3 news-admin/scripts/test-network.py "$STAGE"
echo "== 4. Packaged-build test (fuses, refused switches, no listener)"
python3 news-admin/scripts/test-packaged.py "$STAGE"
echo "== 5. Phase 1 compatibility (real Phase 1 Worker, unchanged)"
node news-admin/scripts/test-phase1-compat.mjs
echo "== 6. Phase 1 suite (frozen; must still pass)"
npm test
echo "== ALL NEWS ADMIN TESTS PASSED"
