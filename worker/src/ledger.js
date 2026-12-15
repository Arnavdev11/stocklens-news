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
 * Phase B  (publish)           build the 30-day snapshot from the committed state and write it to R2 with a conditional put
 *                              (ETag must still be the one this ledger last wrote). Publishes run strictly one after another.
 *                              On any failure R2 keeps the PREVIOUS valid feed.json; the job stays pending and an alarm retries.
 * Alarm                        retries pending publishes (1, 5, 15, 60 minutes, then hourly) and rebuilds the feed daily at 00:05 IST
 *                              so editions leave the 30-day window even on days with no news.
 * Recovery                     if this object's storage is ever empty, it rebuilds itself from the live feed.json after verifying
 *                              EVERY signature in it (the feed contains only signed data, so no secret is needed), a few editions
 *                              per invocation. Until all have verified, and if any fails, every submission is refused (fail closed).
 */
import { DurableObject } from "cloudflare:workers";
import * as E from "../../shared/edition.js";
import { loadConfig, LIMITS } from "./config.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS editions (edition_date TEXT PRIMARY KEY, sequence INTEGER NOT NULL, payload_sha256 TEXT NOT NULL,
  document_sha256 TEXT, envelope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS log (sequence INTEGER PRIMARY KEY, payload_sha256 TEXT NOT NULL, action TEXT NOT NULL,
  edition_date TEXT NOT NULL, accepted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quota (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS staged (idx INTEGER PRIMARY KEY, edition_date TEXT NOT NULL, sequence INTEGER NOT NULL, payload_sha256 TEXT NOT NULL,
  document_sha256 TEXT, envelope TEXT NOT NULL);
`;
const FEED_HTTP = { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=60" };

export class Ledger extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.clock = () => Date.now();          // tests replace this; production always uses the real time
    this.chain = Promise.resolve();          // publishes run strictly one after another
    ctx.blockConcurrencyWhile(async () => { this.sql.exec(SCHEMA); });
  }

  /* ---------- small storage helpers ---------- */
  meta(k, def) { const r = this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray(); return r.length ? r[0].v : def; }
  num(k) { return +this.meta(k, "0"); }
  setMeta(obj) { for (const [k, v] of Object.entries(obj)) this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, String(v)); }
  count(bucket) { const r = this.sql.exec("SELECT n FROM quota WHERE bucket = ?", bucket).toArray(); return r.length ? r[0].n : 0; }
  bump(bucket) { this.sql.exec("INSERT INTO quota (bucket, n) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET n = n + 1", bucket); }

  /* editions as stored (canonical text + the columns the window needs); every stored edition is a publish */
  rows() { return this.sql.exec("SELECT edition_date, sequence, 'publish' AS action, payload_sha256, envelope FROM editions").toArray(); }

  /* ---------- state: ready, or rebuilt from the live feed; nothing becomes active until EVERY edition has verified ----------
     Recovery is done in small steps (RECOVERY_BATCH editions per call, continued by an alarm) so that no single invocation needs
     more CPU than the Workers Free plan allows. Progress is kept in a staging table that is never used for decisions; if the feed
     object changes while recovering, recovery starts again. Until recovery completes, every submission is refused (503). */
  async ensureState(cfg) {
    if (this.meta("state", "") === "ready") return null;
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.meta("state", "") === "ready") return null;
      let obj;
      try { obj = await this.env.FEED.get(cfg.feedKey); } catch (e) { return "the live feed could not be read to set up the ledger"; }
      if (!obj) {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("DELETE FROM staged");
          this.setMeta({ schema: 1, state: "ready", last_sequence: 0, feed_version: 0, published_version: 0, initialised_at: E.istStamp(this.clock()), recovered: "no", recovery_etag: "", recovery_next: 0 });
        });
        return null;
      }
      const text = await obj.text();
      const shape = E.feedShapeProblems(text);
      if (!shape.feed) return "ledger rebuild failed: the live feed did not verify (" + shape.problems[0] + ")";
      const f = shape.feed;
      if (this.meta("recovery_etag", "") !== obj.etag) {
        this.ctx.storage.transactionSync(() => { this.sql.exec("DELETE FROM staged"); this.setMeta({ state: "recovering", recovery_etag: obj.etag, recovery_next: 0 }); });
      }
      let next = this.num("recovery_next");
      const stop = Math.min(f.editions.length, next + LIMITS.RECOVERY_BATCH);
      for (; next < stop; next++) {
        const p = await E.feedEditionProblems(f, next, cfg.trusted);
        if (p.length) return "ledger rebuild failed: the live feed did not verify (" + p[0] + ")";
        const e = f.editions[next];
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("INSERT OR REPLACE INTO staged (idx, edition_date, sequence, payload_sha256, document_sha256, envelope) VALUES (?, ?, ?, ?, ?, ?)",
            next, e.payload.edition_date, e.payload.sequence, e.payload_sha256, e.payload.document_sha256, E.canonical(e));
          this.setMeta({ recovery_next: next + 1 });
        });
      }
      if (next < f.editions.length) {
        await this.ctx.storage.setAlarm(this.clock() + 1000);         // continue shortly, in a fresh invocation
        return "the ledger is being rebuilt from the live feed (" + next + " of " + f.editions.length + " editions verified); try again in a minute";
      }
      const content = E.feedContentId(f);
      const maxSeq = f.editions.reduce((m, e) => Math.max(m, e.payload.sequence), f.last_sequence);
      this.ctx.storage.transactionSync(() => {
        for (const r of this.sql.exec("SELECT * FROM staged").toArray()) {
          this.sql.exec("INSERT OR REPLACE INTO editions (edition_date, sequence, payload_sha256, document_sha256, envelope) VALUES (?, ?, ?, ?, ?)",
            r.edition_date, r.sequence, r.payload_sha256, r.document_sha256, r.envelope);
          this.sql.exec("INSERT OR IGNORE INTO log (sequence, payload_sha256, action, edition_date, accepted_at) VALUES (?, ?, 'recovered', ?, ?)",
            r.sequence, r.payload_sha256, r.edition_date, E.istStamp(this.clock()));
        }
        this.sql.exec("DELETE FROM staged");
        this.setMeta({ schema: 1, state: "ready", last_sequence: maxSeq, feed_version: f.feed_version, published_version: f.feed_version,
          feed_etag: obj.etag, published_content: content, published_at: f.generated_at, initialised_at: E.istStamp(this.clock()), recovered: "yes", recovery_etag: "", recovery_next: 0 });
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
    const res = this.ctx.storage.transactionSync(() => this.applySync(chk.envelope, now, cfg));
    if (!res.changed) return res;
    const pub = await this.publish();
    await this.scheduleAlarm();
    res.body.published = pub.published;
    if (!pub.published) { res.body.pending = true; res.body.message = "Accepted. Publishing to the feed is pending and will be retried automatically; the previous feed stays live until then."; }
    else res.body.message = "Accepted and published.";
    return res;
  }

  /* Phase A: synchronous, inside one transaction. Returns { code, body, changed }. */
  applySync(env, now, cfg) {
    const pl = env.payload, sha = env.payload_sha256, seq = pl.sequence;
    const stamp = E.istStamp(now), hour = "h:" + stamp.slice(0, 13), day = "d:" + stamp.slice(0, 10);
    this.sql.exec("DELETE FROM quota WHERE bucket NOT IN (?, ?, ?, ?)", "acc:" + hour, "acc:" + day, "ref:" + hour, "ref:" + day);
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

    const cur = this.sql.exec("SELECT sequence, document_sha256, envelope FROM editions WHERE edition_date = ?", pl.edition_date).toArray()[0];
    if (pl.action === "publish") {
      if (cur && cur.document_sha256 === pl.document_sha256 && E.canonical(JSON.parse(cur.envelope).payload.items) === E.canonical(pl.items))
        return refused(409, "duplicate", "This edition is identical to the one already published for " + pl.edition_date + ".");
      this.sql.exec("INSERT OR REPLACE INTO editions (edition_date, sequence, payload_sha256, document_sha256, envelope) VALUES (?, ?, ?, ?, ?)",
        pl.edition_date, seq, sha, pl.document_sha256, E.canonical(env));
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

  /* ---------- Phase B: publish the committed state to R2, one at a time ---------- */
  publish() {
    const run = this.chain.then(() => this.publishOnce());
    this.chain = run.catch(() => undefined);
    return run.catch((e) => ({ published: false, error: String(e && e.message || e) }));
  }

  async publishOnce() {
    const cfg = await loadConfig(this.env);
    if (cfg.error) return { published: false, error: cfg.error };
    const target = this.num("feed_version");
    if (this.num("published_version") >= target) return { published: true, unchanged: true };
    const now = this.clock();
    const built = E.buildFeedText(this.rows(), now, { last_sequence: this.num("last_sequence"), feed_version: target });
    const text = built.text, content = built.contentId, generatedAt = E.istStamp(now);
    const fail = (why) => {
      this.ctx.storage.transactionSync(() => this.setMeta({ last_error: E.istStamp(this.clock()) + " " + why, retry_count: this.num("retry_count") + 1 }));
      return { published: false, error: why };
    };
    if (E.utf8(text).length > E.MAX_FEED_BYTES) return fail("the feed would exceed " + E.MAX_FEED_BYTES + " bytes");
    const etag = this.meta("feed_etag", "");
    const opts = (match) => ({ httpMetadata: FEED_HTTP, customMetadata: { feed_version: String(target) }, onlyIf: match ? { etagMatches: match } : undefined });
    let put;
    try {
      put = await this.env.FEED.put(cfg.feedKey, text, opts(etag));
      if (put === null) {
        // the object is not the one this ledger last wrote (changed outside the ledger). The ledger is the authority: record it,
        // then replace the object - still conditionally, against what is there now.
        const head = await this.env.FEED.head(cfg.feedKey);
        this.ctx.storage.transactionSync(() => this.setMeta({ warning: E.istStamp(this.clock()) + " feed object was changed outside the ledger; it was replaced with the ledger's state" }));
        put = await this.env.FEED.put(cfg.feedKey, text, opts(head ? head.etag : ""));
        if (put === null) return fail("the feed object kept changing during the write");
      }
    } catch (e) {
      return fail("writing the feed failed: " + String(e && e.message || e).slice(0, 200));
    }
    this.ctx.storage.transactionSync(() => {
      // only move forward: a later submission may have bumped feed_version meanwhile; it publishes next in the chain
      this.setMeta({ feed_etag: put.etag, published_version: Math.max(target, this.num("published_version")), published_content: content, published_at: generatedAt, last_error: "", retry_count: 0 });
    });
    return { published: true, feed_version: target };
  }

  /* ---------- alarms: retries and the daily rebuild ---------- */
  nextDaily(now) {
    const today = E.istDate(now), d = E.dateDays(today) + 1;
    return d * 86400000 - 330 * 60000 + LIMITS.DAILY_MINUTE_IST * 60000;     // 00:05 IST tomorrow
  }
  async scheduleAlarm() {
    const now = this.clock(), pending = this.num("published_version") < this.num("feed_version");
    const r = this.num("retry_count"), minutes = LIMITS.RETRY_MINUTES[Math.min(r > 0 ? r - 1 : 0, LIMITS.RETRY_MINUTES.length - 1)];
    const at = pending ? now + minutes * 60000 : this.nextDaily(now);
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || at < cur || (!pending && cur < now)) await this.ctx.storage.setAlarm(at);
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
      const now = this.clock();
      const content = E.buildFeedText(this.rows(), now, { last_sequence: 0, feed_version: 0 }).contentId;
      if (content !== this.meta("published_content", "")) {
        this.ctx.storage.transactionSync(() => this.setMeta({ feed_version: this.num("feed_version") + 1 }));
        await this.publish();
      }
    }
    const pending = this.num("published_version") < this.num("feed_version");
    const r = this.num("retry_count"), minutes = LIMITS.RETRY_MINUTES[Math.min(Math.max(r - 1, 0), LIMITS.RETRY_MINUTES.length - 1)];
    await this.ctx.storage.setAlarm(pending ? this.clock() + minutes * 60000 : this.nextDaily(this.clock()));
  }

  /* ---------- status (no news text, nothing private) ---------- */
  async status() {
    const cfg = await loadConfig(this.env);
    if (cfg.error) return { configured: false, error: cfg.error };
    const stateError = await this.ensureState(cfg);
    if (stateError) return { configured: true, publishing_enabled: cfg.publishingEnabled, state: this.meta("state", "") === "recovering" && !/failed/.test(stateError) ? "recovering" : "unavailable", error: stateError };
    return {
      configured: true, publishing_enabled: cfg.publishingEnabled, state: "ready", trusted_key_ids: cfg.keyIds,
      last_sequence: this.num("last_sequence"), feed_version: this.num("feed_version"), published_version: this.num("published_version"),
      pending: this.num("published_version") < this.num("feed_version"), published_at: this.meta("published_at", null),
      active_editions: this.sql.exec("SELECT COUNT(*) AS n FROM editions").one().n, last_error: this.meta("last_error", "") || null,
      warning: this.meta("warning", "") || null, recovered_from_feed: this.meta("recovered", "no") === "yes",
    };
  }
}
