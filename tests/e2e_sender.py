#!/usr/bin/env python3
"""End-to-end test, fully local: real Worker in `wrangler dev --local` (workerd + local Durable Object), publishing to a fake
Cloudflare Pages API + pages.dev site on 127.0.0.1 (tools/fake-cloudflare-server.mjs), with the Sender page built for it and
driven in headless Chrome. Throwaway key and synthetic editions; nothing leaves this machine.

    python3 tests/e2e_sender.py          (needs: npm ci, python3 -m pip install playwright, a Chrome/Chromium)
"""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
# the page's CSP forbids eval, so waits use locators (no page.wait_for_function)

ROOT = Path(__file__).resolve().parent.parent
PORT, API_PORT, SITE_PORT = 8788, 8797, 8798
URL = f"http://127.0.0.1:{PORT}"
SITE = f"http://127.0.0.1:{SITE_PORT}"
FAKE = {"FAKE_ACCOUNT_ID": "0123456789abcdef0123456789abcdef", "FAKE_PROJECT": "stocklens-news-feed-e2e", "FAKE_TOKEN": "e2e-pages-token-not-a-secret-0000"}
failures = []

def check(cond, what):
    print(("  ok   " if cond else "  FAIL ") + what)
    if not cond: failures.append(what)

def check_feed(tmp):
    out = subprocess.run(["node", str(ROOT / "tools/check-feed.mjs"), SITE, str(tmp / "trusted-keys.json")], capture_output=True, text=True)
    return json.loads(out.stdout.strip().splitlines()[-1])

def deployments():
    with urllib.request.urlopen(SITE + "/__deployments", timeout=5) as r: return json.load(r)

def status():
    with urllib.request.urlopen(URL + "/v1/status", timeout=5) as r: return json.load(r)

def main():
    tmp = Path(tempfile.mkdtemp(prefix="sln-e2e-"))
    info = json.loads(subprocess.check_output(["node", str(ROOT / "tools/make-test-editions.mjs"), str(tmp)], text=True))
    (tmp / "dev.vars").write_text("PUBLISHING_ENABLED=true\nTRUSTED_KEYS=" + (tmp / "trusted-keys.json").read_text() + "\n" +
        f"CF_API_BASE=http://127.0.0.1:{API_PORT}\nFEED_URL={SITE}\nCF_ACCOUNT_ID={FAKE['FAKE_ACCOUNT_ID']}\nPAGES_PROJECT={FAKE['FAKE_PROJECT']}\nCF_PAGES_TOKEN={FAKE['FAKE_TOKEN']}\n")
    env = dict(os.environ, WRANGLER_SEND_METRICS="false", CI="1")
    fake = subprocess.Popen(["node", str(ROOT / "tools/fake-cloudflare-server.mjs")], env=dict(env, FAKE_API_PORT=str(API_PORT), FAKE_SITE_PORT=str(SITE_PORT), **FAKE),
                            stdout=open(tmp / "fake.log", "w"), stderr=subprocess.STDOUT, start_new_session=True)
    log = open(tmp / "wrangler.log", "w")
    proc = subprocess.Popen(["npx", "wrangler", "dev", "--local", "--port", str(PORT), "--ip", "127.0.0.1", "--env-file", str(tmp / "dev.vars"),
                             "--persist-to", str(tmp / "state")], cwd=ROOT / "worker", env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        for _ in range(120):
            try: status(); deployments(); break
            except Exception: time.sleep(0.5)
        else: raise SystemExit("wrangler dev did not start; see " + str(tmp / "wrangler.log"))
        sender = tmp / "sender.html"
        subprocess.check_call(["node", str(ROOT / "sender/build.js"), "--submit-url", URL, "--trusted-keys", str(tmp / "trusted-keys.json"),
                               "--out", str(sender), "--allow-insecure-loopback"])
        run_browser(tmp, sender, info)
        print("Visitor view of the public feed (fake pages.dev):")
        feed = check_feed(tmp)
        check(feed["ok"] and feed["editions"] == 0, "after the withdrawal the public feed verifies and holds no editions")
    finally:
        os.killpg(fake.pid, signal.SIGTERM)
        os.killpg(proc.pid, signal.SIGTERM)
        try: proc.wait(10)
        except Exception: os.killpg(proc.pid, signal.SIGKILL)
        shutil.rmtree(tmp, ignore_errors=True)
    print("\nE2E:", "PASS" if not failures else f"{len(failures)} FAILURE(S)")
    sys.exit(1 if failures else 0)

def run_browser(tmp, sender, info):
    with sync_playwright() as p:
        try: browser = p.chromium.launch(channel="chrome")
        except Exception: browser = p.chromium.launch()
        page = browser.new_page()
        def load(name):
            page.set_input_files("#file", str(tmp / name))
            expect(page.locator("#check")).to_contain_text("verified locally")
        console, dialogs, requests = [], [], []
        page.on("console", lambda m: console.append(m.type + ": " + m.text))
        page.on("pageerror", lambda e: console.append("pageerror: " + str(e)))
        page.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
        page.on("request", lambda r: requests.append((r.method, r.url, r.headers.get("cookie"), r.headers.get("authorization"))))

        print("Default (unconfigured) build:")
        page.goto((ROOT / "sender/StockLensNewsSender.html").as_uri())
        check("not configured" in page.text_content("#config-banner"), "default build says it is not configured")
        check(page.is_disabled("#status"), "default build cannot contact any server")

        print("Configured build:")
        page.goto(sender.as_uri())
        check(page.is_hidden("#config-banner"), "configured build shows no warning")
        csp = page.get_attribute('meta[http-equiv="Content-Security-Policy"]', "content")
        check("connect-src " + URL in csp and "default-src 'none'" in csp and "unsafe-inline" not in csp, "CSP is strict and limited to the submit address")

        page.set_input_files("#file", str(tmp / "not-json.json")); expect(page.locator("#check")).to_contain_text("not a valid", timeout=5000)
        check("not a valid signed edition" in page.text_content("#check"), "a non-edition file is refused locally")
        page.set_input_files("#file", str(tmp / "tampered.json")); expect(page.locator("#check")).to_contain_text("does NOT match")
        check("does NOT match" in page.text_content("#check") and page.is_hidden("#send"), "a tampered file is refused locally and cannot be sent")
        page.set_input_files("#file", str(tmp / "not-json.json")); expect(page.locator("#check")).to_contain_text("not a valid")
        page.set_input_files("#file", str(tmp / "other-key.json")); expect(page.locator("#check")).to_contain_text("does NOT match")
        check("does NOT match" in page.text_content("#check"), "a file signed by an untrusted key is refused locally")

        load("good.json")
        check("verified locally" in page.text_content("#check"), "the good edition verifies locally (trailing newline tolerated)")
        items = page.locator("ol.items li").all_text_contents()
        check(len(items) == info["items"], "all items are previewed")
        check("<img src=x onerror=alert(1)> must show as plain text" in items, "markup in news text is shown as plain text")
        check(page.locator("#items img").count() == 0, "no element was created from news text")
        check(any("₹1,250 Cr" in t for t in items) and any("उदाहरण" in t for t in items), "rupee sign and Hindi preserved exactly")
        check(page.is_disabled("#go"), "Send stays disabled until the confirmation box is ticked")

        page.click("#dry"); expect(page.locator("#outcome")).to_contain_text("verified")
        check(status()["last_sequence"] == 0, "server check-only changes nothing")
        page.check("#confirm"); page.click("#go")
        expect(page.locator("#outcome")).to_have_text(re.compile(r"^Accepted"))
        check("Accepted and published" in page.text_content("#outcome"), "sending publishes")
        s = status()
        check(s["published_version"] == 1 and s["active_editions"] == 1 and not s["pending"] and s["deployments_this_month"] == 1, "server ledger updated and one Pages deployment made")
        feed = check_feed(tmp)
        check(feed["ok"] and feed["editions"] == 1 and feed["cors_allow_origin"] == "https://getstocklens.in", "public feed verifies (signature checked by a reader) with CORS for getstocklens.in only")

        load("good.json"); page.check("#confirm"); page.click("#go")
        expect(page.locator("#outcome")).to_contain_text("already accepted")
        check(status()["published_version"] == 1, "re-sending the same file is safe (no second publish)")

        load("withdraw.json")
        check("REMOVED" in page.text_content("#confirm-text"), "a withdrawal is clearly labelled")
        page.check("#confirm"); page.click("#go")
        expect(page.locator("#outcome")).to_have_text(re.compile(r"^Accepted"))
        check(status()["active_editions"] == 0, "withdrawal removes the edition")
        check(deployments()["count"] == 1, "superseded deployments were deleted (withdrawn text not left at an old address)")
        load("good.json"); page.check("#confirm"); page.click("#go")
        expect(page.locator("#outcome")).to_contain_text("replaced or withdrawn")
        check(status()["active_editions"] == 0, "re-sending a withdrawn edition does not bring it back")

        page.click("#status"); expect(page.locator("#status-out")).to_contain_text("Ledger")
        check("Publishing: ON" in page.text_content("#status-out"), "status button works")

        check(not dialogs, "no dialog was ever opened")
        check(not [c for c in console if "error" in c.lower()], "no console errors or CSP violations: " + "; ".join(console)[:300])
        check(all(u.startswith(URL + "/v1/") for m, u, *_ in requests if not u.startswith("file:")), "the page contacts only the submit address (never the feed or the Pages API)")
        check(all(c is None and a is None for *_, c, a in requests), "no cookies or credentials are ever sent")
        browser.close()

if __name__ == "__main__":
    main()
