/*
 * Ledger - ONE SQLite-backed Durable Object ("ledger-v1"). It is the only authority on what has been accepted.
 *
 * Why this is atomic: a Durable Object runs single-threaded in one place, and its SQLite storage is transactional and strongly
 * consistent. Phase A (all checks + all writes for one submission) runs inside ONE synchronous transaction with no awaits and no
 * network calls, so two submissions can never both pass the same sequence check. Workers KV (eventually consistent) is not used.
 *
 * Phase A  (transactionSync)  re-check -> quotas -> already accepted? -> conflict? -> replay (sequence must exceed the last
 *                              accepted one and MIN_SEQUENCE) -> duplicate content? -> store/replace/withdraw the date's edition ->
 *                              log -> last_sequence -> feed_version + 1.   Either all of it happens or none of it.
 * Phase B  (publish)           build the 30-day feed (index + one file per edition) from the committed state and deploy it as a
 *                              new PRODUCTION deployment of the Cloudflare Pages project (Direct Upload). Publishes run strictly
 *                              one after another. On any failure the previous deployment stays live; the job stays pending and
 *                              an alarm retries. After success, superseded deployments are deleted so withdrawn or corrected
 *                              editions are not left reachable at old deployment addresses.
 * Alarm                        retries pending publishes (1, 5, 15, 60 minutes, then hourly), retries deleting old deployments,
 *                              and rebuilds the feed daily at 00:05 IST so editions leave the 30-day window on days without news.
 * Recovery                     if this object's storage is ever empty, it rebuilds itself from the live feed on pages.dev after
 *                              verifying EVERY edition's signature (the feed contains only signed data, so no secret is needed),
 *                              a few editions per invocation. Until all have verified, and if any fails, submissions are refused.
 */
import { DurableObject } from "cloudflare:workers";
import * as E from "../../shared/edition.js";
import { pagesAssetHash } from "../../shared/blake3.js";
import { loadConfig, LIMITS } from "./config.js";
import { PagesClient } from "./pages.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS editions (edition_date TEXT PRIMARY KEY, sequence INTEGER NOT NULL, payload_sha256 TEXT NOT NULL,
  document_sha256 TEXT, asset_hash TEXT NOT NULL, envelope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS log (sequence INTEGER PRIMARY KEY, payload_sha256 TEXT NOT NULL, action TEXT NOT NULL,
  edition_date TEXT NOT NULL, accepted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quota (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS staged (idx INTEGER PRIMARY KEY, edition_date TEXT NOT NULL, sequence INTEGER NOT NULL, payload_sha256 TEXT NOT NULL,
  document_sha256 TEXT, asset_hash TEXT NOT NULL, envelope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stale_deployments (id TEXT PRIMARY KEY, since TEXT NOT NULL);
`;
const NOT_FOUND_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title></head><body>Not found.</body></html>\n';
const NOT_FOUND_BYTES = E.utf8(NOT_FOUND_HTML);

/* the Pages _headers file: CORS for the GetStockLens site only, no sniffing, not indexed */
export function headersFile(allowedOrigin) {
  return ["/v1/*", "  Access-Control-Allow-Origin: " + allowedOrigin, "  Access-Control-Allow-Methods: GET, HEAD", "  X-Content-Type-Options: nosniff",
    "/*", "  X-Robots-Tag: noindex", "  Referrer-Policy: no-referrer", ""].join("\n");
}

export class Ledger extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.clock = () => Date.now();             // tests replace this; production always uses the real time
    this.http = (u, i) => fetch(u, i);          // tests replace this with a fake Cloudflare API / pages.dev
    this.chain = Promise.resolve();             // publishes run strictly one after another
    ctx.blockConcurrencyWhile(async () => { this.sql.exec(SCHEMA); });
  }

  /* ---------- small storage helpers ---------- */
  meta(k, def) { const r = this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray(); return r.length ? r[0].v : def; }
  num(k) { return +this.meta(k, "0"); }
  setMeta(obj) { for (const [k, v] of Object.entries(obj)) this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, String(v)); }
  count(bucket) { const r = this.sql.exec("SELECT n FROM quota WHERE bucket = ?", bucket).toArray(); return r.length ? r[0].n : 0; }
  bump(bucket) { this.sql.exec("INSERT INTO quota (bucket, n) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET n = n + 1", bucket); }
  rows() { return this.sql.exec("SELECT edition_date, sequence, payload_sha256, asset_hash, envelope FROM editions").toArray(); }
  deployBucket(now) { return "deploy:" + new Date(now).toISOString().slice(0, 7); }      // calendar month (UTC)
  deployBudgetLeft(now) { return LIMITS.MAX_DEPLOYS_PER_MONTH - this.count(this.deployBucket(now)); }

  async readFeedFile(cfg, path) {
    const res = await this.http(cfg.pages.feedUrl + "/" + path, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(20000) });
    if (res.status === 404) return { missing: true };
    if (!res.ok) throw new Error("reading " + path + " from the feed site failed: HTTP " + res.status);
    return { text: await res.text() };
  }

  /* ---------- state: ready, or rebuilt from the live feed; nothing becomes active until EVERY edition has verified ----------
     Recovery runs in small steps (at most RECOVERY_BATCH editions / RECOVERY_BYTES per call, continued by an alarm) so no invocation needs
     more CPU than the Workers Free plan allows. Progress is kept in a staging table that is never used for decisions; if the
     feed index changes while recovering, recovery starts again. A feed index that is absent (HTTP 404) means a fresh start;
     any other failure is retried and never treated as "absent". */
  async ensureState(cfg) {
    if (this.meta("state", "") === "ready") return null;
    if (!cfg.pages) return "waiting for the Pages settings (" + cfg.pagesProblem + ")";
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.meta("state", "") === "ready") return null;
      let idx;
      try { idx = await this.readFeedFile(cfg, E.FEED_PATH); } catch (e) { return "the live feed could not be read to set up the ledger"; }
      if (idx.missing) {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("DELETE FROM staged");
          this.setMeta({ schema: 2, state: "ready", last_sequence: 0, feed_version: 0, published_version: 0, initialised_at: E.istStamp(this.clock()), recovered: "no", recovery_id: "", recovery_next: 0 });
        });
        return null;
      }
      const shape = E.checkFeedIndexText(idx.text);
      if (!shape.feed) return "ledger rebuild failed: the live feed did not verify (" + shape.problems[0] + ")";
      const f = shape.feed, id = await E.sha256Hex(E.utf8(idx.text));
      if (this.meta("recovery_id", "") !== id) {
        this.ctx.storage.transactionSync(() => { this.sql.exec("DELETE FROM staged"); this.setMeta({ state: "recovering", recovery_id: id, recovery_next: 0 }); });
      }
      let next = this.num("recovery_next"), bytes = 0;
      const stop = Math.min(f.editions.length, next + LIMITS.RECOVERY_BATCH);
      for (; next < stop && bytes < LIMITS.RECOVERY_BYTES; next++) {
        const entry = f.editions[next];
        let file;
        try { file = await this.readFeedFile(cfg, entry.path); } catch (e) { return "the live feed could not be read to set up the ledger"; }
        if (file.missing) return "ledger rebuild failed: the live feed did not verify (" + entry.edition_date + ": edition file missing)";
        const r = await E.checkFeedEditionText(entry, file.text, cfg.trusted);
        if (!r.envelope) return "ledger rebuild failed: the live feed did not verify (" + r.problems[0] + ")";
        const asset = pagesAssetHash(E.utf8(file.text), "json");
        bytes += file.text.length;
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("INSERT OR REPLACE INTO staged (idx, edition_date, sequence, payload_sha256, document_sha256, asset_hash, envelope) VALUES (?, ?, ?, ?, ?, ?, ?)",
            next, entry.edition_date, entry.sequence, entry.payload_sha256, r.envelope.payload.document_sha256, asset, file.text);
          this.setMeta({ recovery_next: next + 1 });
        });
      }
      if (next < f.editions.length) {
        await this.ctx.storage.setAlarm(this.clock() + 1000);         // continue shortly, in a fresh invocation
        return "the ledger is being rebuilt from the live feed (" + next + " of " + f.editions.length + " editions verified); try again in a minute";
      }
      const maxSeq = f.editions.reduce((m, e) => Math.max(m, e.sequence), f.last_sequence);
      this.ctx.storage.transactionSync(() => {
        for (const r of this.sql.exec("SELECT * FROM staged").toArray()) {
          this.sql.exec("INSERT OR REPLACE INTO editions (edition_date, sequence, payload_sha256, document_sha256, asset_hash, envelope) VALUES (?, ?, ?, ?, ?, ?)",
            r.edition_date, r.sequence, r.payload_sha256, r.document_sha256, r.asset_hash, r.envelope);
          this.sql.exec("INSERT OR IGNORE INTO log (sequence, payload_sha256, action, edition_date, accepted_at) VALUES (?, ?, 'recovered', ?, ?)",
            r.sequence, r.payload_sha256, r.edition_date, E.istStamp(this.clock()));
        }
        this.sql.exec("DELETE FROM staged");
        this.setMeta({ schema: 2, state: "ready", last_sequence: maxSeq, feed_version: f.feed_version, published_version: f.feed_version,
          published_content: E.feedContentId(f), published_at: f.generated_at, initialised_at: E.istStamp(this.clock()), recovered: "yes", recovery_id: "", recovery_next: 0 });
      });
      return null;
    });
  }

  /* ---------- submission ---------- */
  async submit(text) {
    const cfg = await loadConfig(this.env);
    if (cfg.error) return { code: 503, body: { status: "refused", code: "not_configured", message: cfg.error } };
    if (!cfg.publishingEnabled) return { code: 503, body: { status: "refused", code: "publishing_disabled", message: "Publishing is switched off." } };
    const stateError = await this.ensureState(cfg);
    if (stateError) return { code: 503, body: { status: "refused", code: "ledger_unavailable", message: stateError } };
    const now = this.clock();
    const chk = await E.checkEditionText(text, cfg.trusted, now);          // the ledger is the security boundary: check again
    if (chk.stage !== "ok") return { code: chk.stage === "signature" ? 403 : chk.stage === "time" ? 422 : 400, body: { status: "refused", code: "invalid_" + chk.stage, problems: chk.problems.slice(0, LIMITS.MAX_PROBLEMS_SHOWN) } };
    const asset = chk.envelope.payload.action === "publish" ? pagesAssetHash(E.utf8(text), "json") : null;   // computed outside the transaction
    const res = this.ctx.storage.transactionSync(() => this.applySync(chk.envelope, text, asset, now, cfg));
    if (!res.changed) return res;
    const pub = await this.publish();
    await this.scheduleAlarm();
    res.body.published = pub.published;
    if (!pub.published) { res.body.pending = true; res.body.message = "Accepted. Publishing to the feed is pending and will be retried automatically; the previous feed stays live until then."; }
    else res.body.message = "Accepted and published.";
    return res;
  }

  /* Phase A: synchronous, inside one transaction. Returns { code, body, changed }. */
  applySync(env, text, asset, now, cfg) {
    const pl = env.payload, sha = env.payload_sha256, seq = pl.sequence;
    const stamp = E.istStamp(now), hour = "h:" + stamp.slice(0, 13), day = "d:" + stamp.slice(0, 10);
    this.sql.exec("DELETE FROM quota WHERE (bucket LIKE 'acc:%' OR bucket LIKE 'ref:%') AND bucket NOT IN (?, ?, ?, ?)", "acc:" + hour, "acc:" + day, "ref:" + hour, "ref:" + day);
    this.sql.exec("DELETE FROM quota WHERE bucket LIKE 'deploy:%' AND bucket < ?", "deploy:" + new Date(now - 62 * 86400000).toISOString().slice(0, 7));
    const refused = (code, status, message, extra) => { this.bump("ref:" + hour); this.bump("ref:" + day); return { code, changed: false, body: Object.assign({ status: "refused", code: status, message }, extra || {}) }; };
    if (this.count("ref:" + hour) >= LIMITS.MAX_REFUSED_PER_HOUR) return { code: 429, changed: false, body: { status: "refused", code: "cooling_down", message: "Too many refused editions this hour. Try again next hour." } };

    const seen = this.sql.exec("SELECT payload_sha256 FROM log WHERE sequence = ?", seq).toArray();
    if (seen.length) {
      if (seen[0].payload_sha256 === sha) {
        const pending = this.num("published_version") < this.num("feed_version");
        const live = this.sql.exec("SELECT payload_sha256 FROM editions WHERE edition_date = ?", pl.edition_date).toArray()[0];
        const superseded = pl.action === "publish" && (!live || live.payload_sha256 !== sha);
        return { code: 200, changed: false, body: { status: "already_accepted", sequence: seq, edition_date: pl.edition_date, pending, superseded,
          message: superseded ? "This edition was accepted earlier but has since been replaced or withdrawn. Nothing was changed."
            : pending ? "This edition was already accepted; publishing is pending and is retried automatically." : "This edition was already accepted and published. Nothing was changed." } };
      }
      return refused(409, "conflict", "A different edition with this sequence number was already accepted.");
    }
    const last = this.num("last_sequence");
    if (seq <= last) return refused(409, "replay", "This edition is older than the last accepted one.", { last_sequence: last });
    if (seq < cfg.minSequence) return refused(409, "replay", "This edition is below the configured minimum sequence.", { min_sequence: cfg.minSequence });
    if (this.count("acc:" + hour) >= LIMITS.MAX_ACCEPTED_PER_HOUR || this.count("acc:" + day) >= LIMITS.MAX_ACCEPTED_PER_DAY)
      return { code: 429, changed: false, body: { status: "refused", code: "quota", message: "The hourly or daily limit of accepted editions was reached. Try again later." } };
    if (this.deployBudgetLeft(now) <= 0)
      return { code: 429, changed: false, body: { status: "refused", code: "deploy_budget", message: "This month's Cloudflare Pages deployment budget is used up; nothing can be published until next month." } };

    const cur = this.sql.exec("SELECT sequence, document_sha256, envelope FROM editions WHERE edition_date = ?", pl.edition_date).toArray()[0];
    if (pl.action === "publish") {
      if (cur && cur.document_sha256 === pl.document_sha256 && E.canonical(JSON.parse(cur.envelope).payload.items) === E.canonical(pl.items))
        return refused(409, "duplicate", "This edition is identical to the one already published for " + pl.edition_date + ".");
      this.sql.exec("INSERT OR REPLACE INTO editions (edition_date, sequence, payload_sha256, document_sha256, asset_hash, envelope) VALUES (?, ?, ?, ?, ?, ?)",
        pl.edition_date, seq, sha, pl.document_sha256, asset, text);
    } else {
      if (!cur) return refused(404, "nothing_to_withdraw", "Nothing is published for " + pl.edition_date + ".");
      this.sql.exec("DELETE FROM editions WHERE edition_date = ?", pl.edition_date);
    }
    this.sql.exec("INSERT INTO log (sequence, payload_sha256, action, edition_date, accepted_at) VALUES (?, ?, ?, ?, ?)", seq, sha, pl.action, pl.edition_date, stamp);
    const version = this.num("feed_version") + 1;
    this.setMeta({ last_sequence: seq, last_payload_sha256: sha, feed_version: version });
    this.bump("acc:" + hour); this.bump("acc:" + day);
    return { code: 202, changed: true, body: { status: "accepted", action: pl.action, edition_date: pl.edition_date, sequence: seq, feed_version: version, replaced: pl.action === "publish" && !!cur } };
  }

  /* ---------- Phase B: deploy the committed state to Pages, one at a time ---------- */
  publish() {
    const run = this.chain.then(() => this.publishOnce());
    this.chain = run.catch(() => undefined);
    return run.catch((e) => ({ published: false, error: String(e && e.message || e) }));
  }

  /* the complete file set for the current state (index + every active edition + 404 page) */
  buildFiles(now, feedVersion) {
    const rows = this.rows();
    const feed = E.buildFeed(rows, now, { last_sequence: this.num("last_sequence"), feed_version: feedVersion });
    const indexText = E.canonical(feed), indexBytes = E.utf8(indexText);
    const byPath = new Map(rows.map((r) => [E.editionPath(r.payload_sha256), r]));
    const files = [
      { path: "404.html", bytes: NOT_FOUND_BYTES, hash: pagesAssetHash(NOT_FOUND_BYTES, "html"), contentType: "text/html" },
      { path: E.FEED_PATH, bytes: indexBytes, hash: pagesAssetHash(indexBytes, "json"), contentType: "application/json" },
    ];
    for (const e of feed.editions) { const r = byPath.get(e.path); files.push({ path: e.path, bytes: E.utf8(r.envelope), hash: r.asset_hash, contentType: "application/json" }); }
    return { feed, files, indexBytes };
  }

  async publishOnce() {
    const cfg = await loadConfig(this.env);
    if (cfg.error) return { published: false, error: cfg.error };
    const target = this.num("feed_version");
    if (this.num("published_version") >= target) { await this.cleanupStale(cfg); return { published: true, unchanged: true }; }
    const now = this.clock();
    const fail = (why) => {
      this.ctx.storage.transactionSync(() => this.setMeta({ last_error: E.istStamp(this.clock()) + " " + why, retry_count: this.num("retry_count") + 1 }));
      return { published: false, error: why };
    };
    if (!cfg.pages) return fail("the Pages settings are incomplete: " + cfg.pagesProblem);
    if (this.deployBudgetLeft(now) <= 0) return fail("this month's Pages deployment budget (" + LIMITS.MAX_DEPLOYS_PER_MONTH + ") is used up");
    const { feed, files, indexBytes } = this.buildFiles(now, target);
    if (indexBytes.length > E.MAX_FEED_BYTES) return fail("the feed index would exceed " + E.MAX_FEED_BYTES + " bytes");
    const pages = new PagesClient(Object.assign({}, cfg.pages, { http: this.http }));
    let deployed, before;
    try {
      before = await pages.productionDeploymentId();
      const ours = this.meta("deployment_id", "");
      if (before && ours && before !== ours)
        this.ctx.storage.transactionSync(() => this.setMeta({ warning: E.istStamp(this.clock()) + " the Pages project's production deployment was changed outside the ledger; it is being replaced with the ledger's state" }));
      this.ctx.storage.transactionSync(() => this.bump(this.deployBucket(now)));      // counted before the attempt: never under-counted
      deployed = await pages.deploy(files, headersFile(cfg.pages.allowedOrigin));
    } catch (e) {
      return fail("publishing to Pages failed: " + String(e && e.message || e).slice(0, 200));
    }
    this.ctx.storage.transactionSync(() => {
      // only move forward: a later submission may have bumped feed_version meanwhile; it publishes next in the chain
      for (const old of [before, this.meta("deployment_id", "")]) if (old && old !== deployed.id)
        this.sql.exec("INSERT OR IGNORE INTO stale_deployments (id, since) VALUES (?, ?)", old, E.istStamp(this.clock()));
      this.setMeta({ deployment_id: deployed.id, published_version: Math.max(target, this.num("published_version")), published_content: E.feedContentId(feed),
        published_at: feed.generated_at, last_error: "", retry_count: 0 });
    });
    await this.cleanupStale(cfg, pages);
    return { published: true, feed_version: target, deployment_id: deployed.id };
  }

  /* delete superseded deployments (best effort; retried by later publishes and alarms) */
  async cleanupStale(cfg, client) {
    if (!cfg.pages) return;
    const ids = this.sql.exec("SELECT id FROM stale_deployments ORDER BY since LIMIT 5").toArray().map((r) => r.id);
    if (!ids.length) return;
    const pages = client || new PagesClient(Object.assign({}, cfg.pages, { http: this.http }));
    let failed = 0;
    for (const id of ids) {
      if (id === this.meta("deployment_id", "")) { this.sql.exec("DELETE FROM stale_deployments WHERE id = ?", id); continue; }
      try { await pages.deleteDeployment(id); this.sql.exec("DELETE FROM stale_deployments WHERE id = ?", id); }
      catch (e) { failed++; }
    }
    if (failed) this.ctx.storage.transactionSync(() => this.setMeta({ warning: E.istStamp(this.clock()) + " " + failed + " superseded Pages deployment(s) could not be deleted yet; retried automatically" }));
  }

  /* ---------- alarms: retries and the daily rebuild ---------- */
  nextDaily(now) {
    const today = E.istDate(now), d = E.dateDays(today) + 1;
    return d * 86400000 - 330 * 60000 + LIMITS.DAILY_MINUTE_IST * 60000;     // 00:05 IST tomorrow
  }
  retryDelay() { const r = this.num("retry_count"); return LIMITS.RETRY_MINUTES[Math.min(Math.max(r - 1, 0), LIMITS.RETRY_MINUTES.length - 1)] * 60000; }
  async scheduleAlarm() {
    const now = this.clock(), pending = this.num("published_version") < this.num("feed_version");
    const stale = this.sql.exec("SELECT COUNT(*) AS n FROM stale_deployments").one().n > 0;
    const at = pending ? now + this.retryDelay() : stale ? now + 15 * 60000 : this.nextDaily(now);
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || at < cur || cur < now) await this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    const cfg = await loadConfig(this.env);
    if (cfg.error) { await this.ctx.storage.setAlarm(this.clock() + 60 * 60000); return; }
    const stateError = await this.ensureState(cfg);
    if (stateError) { await this.ctx.storage.setAlarm(this.clock() + (this.meta("state", "") === "recovering" && !/failed/.test(stateError) ? 1000 : 60 * 60000)); return; }
    if (this.num("published_version") < this.num("feed_version")) {
      await this.publish();
    } else {
      // daily rebuild: only when what visitors would see has changed (an edition left the window)
      const content = E.feedContentId(E.buildFeed(this.rows(), this.clock(), { last_sequence: 0, feed_version: 0 }));
      if (content !== this.meta("published_content", "")) {
        this.ctx.storage.transactionSync(() => this.setMeta({ feed_version: this.num("feed_version") + 1 }));
        await this.publish();
      } else {
        await this.cleanupStale(cfg);
      }
    }
    const now = this.clock(), pending = this.num("published_version") < this.num("feed_version");
    const stale = this.sql.exec("SELECT COUNT(*) AS n FROM stale_deployments").one().n > 0;
    await this.ctx.storage.setAlarm(pending ? now + this.retryDelay() : stale ? now + 15 * 60000 : this.nextDaily(now));
  }

  /* ---------- status (no news text, nothing private) ---------- */
  async status() {
    const cfg = await loadConfig(this.env);
    if (cfg.error) return { configured: false, error: cfg.error };
    const base = { configured: true, publishing_enabled: cfg.publishingEnabled, trusted_key_ids: cfg.keyIds, feed_url: cfg.pages ? cfg.pages.feedUrl + "/" + E.FEED_PATH : null };
    const stateError = await this.ensureState(cfg);
    if (stateError) return Object.assign(base, { state: !cfg.pages ? "waiting_for_pages_settings" : this.meta("state", "") === "recovering" && !/failed/.test(stateError) ? "recovering" : "unavailable", error: stateError });
    const now = this.clock();
    return Object.assign(base, {
      state: "ready", last_sequence: this.num("last_sequence"), feed_version: this.num("feed_version"), published_version: this.num("published_version"),
      pending: this.num("published_version") < this.num("feed_version"), published_at: this.meta("published_at", null),
      active_editions: this.sql.exec("SELECT COUNT(*) AS n FROM editions").one().n, last_error: this.meta("last_error", "") || null,
      warning: this.meta("warning", "") || null, recovered_from_feed: this.meta("recovered", "no") === "yes",
      deployments_this_month: this.count(this.deployBucket(now)), deployment_budget_left: Math.max(0, this.deployBudgetLeft(now)),
      superseded_deployments_pending_deletion: this.sql.exec("SELECT COUNT(*) AS n FROM stale_deployments").one().n,
    });
  }
}
