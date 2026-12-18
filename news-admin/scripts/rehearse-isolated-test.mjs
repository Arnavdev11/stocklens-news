// Rehearsal of docs/ISOLATED-SIGNING-TEST.md on Linux (real app + real Phase 1 Sender in Chrome), with screenshots.
// Run as an unprivileged user under xvfb:  node rehearse-isolated-test.mjs <stage> <kit-dir> <screenshots-dir> <work-dir>
import path from "node:path"; import fs from "node:fs"; import assert from "node:assert/strict";
const [stage, kit, shots, work] = process.argv.slice(2);
const pw = await import(path.join(stage, "node_modules/playwright-core/index.mjs"));
const P1 = await import(path.join(stage, "app/core/phase1-edition.mjs"));
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(path.join(work, "out"), { recursive: true });
const log = (...a) => console.log("STEP", ...a);
const app = await pw._electron.launch({ executablePath: path.join(stage, "node_modules/electron/dist/electron"), args: [stage, "--user-data-dir=" + path.join(work, "ud")], env: { ...process.env, NODE_OPTIONS: "" } });
const page = await app.firstWindow(); await page.setViewportSize({ width: 1280, height: 860 }).catch(() => {}); await page.waitForLoadState("domcontentloaded");
const shot = async (n) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, n + ".png") }); log("shot", n); };
const pick = (kind, p) => app.evaluate(({ dialog }, [kind, p]) => { if (kind === "open") dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); else dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, [kind, p]);
const msg = async (re) => { await page.locator("#message").filter({ hasText: re }).waitFor({ timeout: 20000 }); };
const PW = "TEST-ONLY fictional vault 2026";

await page.locator("#vault-none:not(.hidden)").waitFor(); await shot("01-start-screen");
await page.fill("#restore-pw-0", PW); await pick("open", path.join(kit, "NewsAdmin-TEST-vault.vault")); await page.click("#restore-btn-0");
await msg(/Restored from NewsAdmin-TEST-vault\.vault/); await shot("02-test-vault-restored");
const st = (await page.evaluate(() => window.newsAdmin.call("app:status", {}))).data; const today = st.today;
assert.match(await page.locator("#status-line").innerText(), /k_ff67c915e6b1ec5a - TEST KEY: never use for real news/);
await page.click('#tabs button[data-tab="import"]'); await page.fill("#imp-date", today); await page.locator("#imp-cat").selectOption("order-wins");
await pick("open", path.join(kit, "TEST-items.csv")); await page.click("#imp-sheet-btn");
await page.locator("#imp-report").filter({ hasText: "3 item(s) imported" }).waitFor(); await shot("03-csv-imported");
await page.click("#imp-report button"); await page.locator("#rev-list .item").first().waitFor();
const cards = page.locator("#rev-list .item"); assert.equal(await cards.count(), 3);
// item 1 (Alpha): Approve while needs-check -> refused
await cards.nth(0).locator("button", { hasText: "Approve" }).click(); await msg(/needs-check/); await shot("04-approve-refused-needs-check");
// Alpha own-wording -> approve
await cards.nth(0).locator("select.f-rights").selectOption("own-wording"); await cards.nth(0).locator("button", { hasText: "Approve" }).click(); await msg(/Approved/);
// Beta public-filing -> approve (warning)
await page.locator("#rev-list .item").nth(1).locator("select.f-rights").selectOption("public-filing"); await page.locator("#rev-list .item").nth(1).locator("button", { hasText: "Approve" }).click(); await msg(/Approved/);
// Gamma not-cleared -> refused
await page.locator("#rev-list .item").nth(2).locator("select.f-rights").selectOption("not-cleared"); await page.locator("#rev-list .item").nth(2).locator("button", { hasText: "Approve" }).click(); await msg(/not-cleared/);
await page.evaluate(() => window.scrollTo(0, 0)); await shot("05-review-2-approved-1-not-cleared");
// edition preview + sign 1
await page.click('#tabs button[data-tab="edition"]'); await page.fill("#ed-date", today); await page.click("#ed-preview-btn");
await page.locator("#ed-preview").filter({ hasText: "Next sequence" }).waitFor(); await shot("06-edition-preview");
await page.locator("#ed-preview input[type=checkbox]").check();
const e1 = path.join(work, "out", "TEST-edition-1.json"); await pick("save", e1);
await page.locator("#ed-preview button", { hasText: "Sign and save" }).click(); await msg(/Signed edition \d+ \(2 items\)/); await shot("07-signed-edition-1");
// correction: reject Beta, sign again -> higher sequence
await page.click('#tabs button[data-tab="review"]'); await page.fill("#rev-date", today); await page.click("#rev-refresh"); await page.locator("#rev-list .item").first().waitFor();
assert.match(await page.locator("#rev-list .item").nth(1).locator("textarea").first().inputValue(), /TEST Beta/);
await page.locator("#rev-list .item").nth(1).locator("button", { hasText: "Un-approve" }).click(); await page.waitForTimeout(500);
await page.locator("#rev-list .item").nth(1).locator("button", { hasText: "Reject" }).click(); await page.waitForTimeout(500);
await page.click('#tabs button[data-tab="edition"]'); await page.fill("#ed-date", today); await page.click("#ed-preview-btn");
await page.locator("#ed-preview").filter({ hasText: "REPLACE" }).waitFor(); await shot("08-preview-correction-replace-warning");
await page.locator("#ed-preview input[type=checkbox]").check();
const e2 = path.join(work, "out", "TEST-edition-2.json"); await pick("save", e2);
await page.locator("#ed-preview button", { hasText: "Sign and save" }).click(); await msg(/Signed edition \d+ \(1 items\)/);
await page.click('#tabs button[data-tab="history"]'); await page.locator("#hist-editions table").waitFor(); await shot("09-history-two-sequences");
// trusted keys export
await page.click('#tabs button[data-tab="vault"]'); const tk = path.join(work, "out", "TEST-ONLY-trusted-keys.json"); await pick("save", tk);
await page.click("#export-trusted-btn"); await msg(/Saved TEST-ONLY-trusted-keys\.json \(public keys only\)/); await shot("10-trusted-keys-exported");
await app.close();
const s1 = JSON.parse(fs.readFileSync(e1, "utf8")).payload.sequence, s2 = JSON.parse(fs.readFileSync(e2, "utf8")).payload.sequence;
assert.ok(s2 > s1); log("sequences", s1, s2);
assert.deepEqual(JSON.parse(fs.readFileSync(tk, "utf8")), JSON.parse(fs.readFileSync(path.join(kit, "EXPECTED-trusted-keys.json"), "utf8")));
assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(tk, "utf8"))[0]).sort(), ["key_id", "public_key"]);
// tampered copy: change one number inside the text
const tampered = path.join(work, "out", "TEST-edition-tampered.json");
fs.writeFileSync(tampered, fs.readFileSync(e2, "utf8").replace("\u20b9100 Cr", "\u20b9900 Cr"));
assert.notEqual(fs.readFileSync(tampered, "utf8"), fs.readFileSync(e2, "utf8"));
// Phase 1 Sender in Chrome
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const sp = await browser.newPage({ viewport: { width: 1000, height: 900 } });
const requests = []; sp.on("request", (r) => requests.push(r.url()));
const sshot = async (n) => { await sp.waitForTimeout(300); await sp.screenshot({ path: path.join(shots, n + ".png"), fullPage: true }); log("shot", n); };
await sp.goto("file://" + path.join(kit, "Sender-TEST-key.html"));
await sp.setInputFiles("#file", e2); await sp.locator("#check").filter({ hasText: "verified locally" }).waitFor();
assert.match(await sp.locator("#check").innerText(), /Signature verified locally with trusted key k_ff67c915e6b1ec5a/);
await sshot("11-sender-verified-locally");
await sp.setInputFiles("#file", e1); await sp.locator("#check").filter({ hasText: "verified locally" }).waitFor();
await sp.setInputFiles("#file", tampered); await sp.locator("#check").filter({ hasText: "does NOT match" }).waitFor();
assert.ok(await sp.locator("#send").isHidden()); await sshot("12-sender-tampered-rejected");
await sp.goto("file://" + path.join(kit, "Sender-WRONG-key.html"));
await sp.setInputFiles("#file", e2); await sp.locator("#check").filter({ hasText: "does NOT match" }).waitFor();
assert.ok(await sp.locator("#send").isHidden()); await sshot("13-sender-wrong-key-rejected");
assert.ok(requests.every((u) => u.startsWith("file:")), "Sender made a network request: " + requests.join(","));
await browser.close();
console.log("REHEARSAL PASS");
