// Sender logic. `E` (shared/edition.js) and `CONFIG` are inlined above this code by sender/build.js.
// Everything shown on the page is set with textContent - never innerHTML - so news text can never become markup or script.
"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  const state = { text: null, envelope: null, trusted: null };

  function show(el, cls, text) { el.className = "result " + cls; el.textContent = text; }
  function el(tag, text, cls) { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; }

  const configured = CONFIG.trusted_keys.length > 0 && !!CONFIG.submit_url;
  $("endpoint").textContent = CONFIG.submit_url || "none";
  $("keys").textContent = CONFIG.trusted_keys.length ? CONFIG.trusted_keys.map((k) => k.key_id).join(", ") : "none";
  $("build").textContent = CONFIG.build;
  const banner = $("config-banner");
  if (!configured) {
    banner.className = "banner bad";
    banner.textContent = "This Sender is not configured: it has no submit address or no trusted signing key. Build it with sender/build.js (docs/SETUP.md). Files can still be checked locally.";
  }

  async function trusted() {
    if (!state.trusted) state.trusted = await E.importTrustedKeys(CONFIG.trusted_keys);
    return state.trusted;
  }

  function reset() {
    state.text = null; state.envelope = null;
    for (const id of ["preview", "send"]) $(id).classList.add("hidden");
    $("outcome").className = "result hidden";
    $("confirm").checked = false; $("go").disabled = true;
  }

  async function load(file) {
    reset();
    const out = $("check");
    if (!file) return;
    if (file.size > E.MAX_ENVELOPE_BYTES + 2) return show(out, "bad", "This file is too large to be a signed edition (" + file.size + " bytes; the limit is " + E.MAX_ENVELOPE_BYTES + ").");
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
    catch (e) { return show(out, "bad", "This file is not valid UTF-8 text, so it cannot be a signed edition."); }
    // a single trailing line break (added by some editors or downloads) is not part of the signed data
    text = text.replace(/\r?\n$/, "");
    let res;
    try { res = await E.checkEditionText(text, await trusted(), Date.now()); }
    catch (e) { return show(out, "bad", "The file could not be checked: " + (e && e.message || e)); }
    if (res.envelope) renderPreview(res.envelope);
    if (res.stage !== "ok") {
      const head = { structure: "This file is not a valid signed edition.", signature: "The signature does NOT match a trusted News Admin key. Do not send this file.", time: "The signature is valid, but the timing is outside the allowed window." }[res.stage] || "This file was refused.";
      out.className = "result bad"; out.textContent = head;
      const ul = el("ul", null, "problems");
      for (const p of res.problems.slice(0, 20)) ul.appendChild(el("li", p));
      out.appendChild(ul);
      return;
    }
    state.text = text; state.envelope = res.envelope;
    show(out, "ok", "Signature verified locally with trusted key " + res.envelope.payload.key_id + ".");
    $("send").classList.remove("hidden");
    $("confirm-text").textContent = res.envelope.payload.action === "withdraw"
      ? "I want the edition dated " + res.envelope.payload.edition_date + " REMOVED from the website."
      : "I have checked the edition above and want it published.";
    $("dry").disabled = !configured;
    $("go").disabled = !($("confirm").checked && configured);
  }

  function renderPreview(env) {
    const pl = env.payload;
    const facts = $("facts"); facts.textContent = "";
    const add = (k, v) => { facts.appendChild(el("dt", k)); facts.appendChild(el("dd", v)); };
    add("Action", pl.action === "withdraw" ? "Withdraw (remove this date from the website)" : "Publish");
    add("Edition date", pl.edition_date);
    add("Items", String(pl.items.length));
    add("Sequence", String(pl.sequence));
    add("Signed at", pl.signed_at);
    add("Signing key", pl.key_id);
    add("Source document SHA-256", pl.document_sha256 || "-");
    const counts = $("counts"); counts.textContent = "";
    const items = $("items"); items.textContent = "";
    for (const c of E.CATEGORIES) {
      const list = pl.items.filter((i) => i.category === c.key);
      const tr = el("tr"); tr.appendChild(el("td", c.label)); tr.appendChild(el("td", String(list.length), "n")); counts.appendChild(tr);
      if (!list.length) continue;
      items.appendChild(el("h3", c.label));
      const ol = el("ol", null, "items");
      for (const it of list) ol.appendChild(el("li", it.text));
      items.appendChild(ol);
    }
    $("preview").classList.remove("hidden");
  }

  const WORDS = {
    accepted: ["ok", "Accepted."],
    already_accepted: ["ok", "This edition was already accepted earlier. Nothing was changed."],
    verified: ["ok", "The server verified the signature. Nothing was published (check only)."],
  };
  const CODES = {
    replay: "Refused: this edition is older than the last one accepted. Sign a new one in News Admin.",
    conflict: "Refused: a different edition with the same sequence number was already accepted.",
    duplicate: "Refused: this is identical to what is already published for that date.",
    nothing_to_withdraw: "Refused: nothing is published for that date.",
    publishing_disabled: "The server verified the signature, but publishing is switched off. Nothing was published.",
    not_configured: "The server is not configured yet. Nothing was published.",
    ledger_unavailable: "The server's ledger is unavailable. Nothing was published.",
    quota: "Refused: the hourly or daily limit of accepted editions was reached.",
    deploy_budget: "Refused: this month's Cloudflare Pages deployment allowance is used up. Nothing can be published until next month.",
    rate_limiter_unavailable: "Refused: the server's rate limiting is unavailable, so it is refusing all requests. Try again later.",
    cooling_down: "Refused: too many refused editions this hour. Try again next hour.",
    rate_limited: "Too many requests from this connection. Wait a minute and try again.",
  };

  async function submit(dry) {
    const out = $("outcome");
    if (!state.text) return;
    $("go").disabled = true; $("dry").disabled = true;
    show(out, "warn", dry ? "Checking with the server..." : "Sending...");
    let res, body;
    try {
      const headers = { "content-type": "application/json" };
      if (dry) headers["x-stocklens-dry-run"] = "1";
      res = await fetch(CONFIG.submit_url.replace(/\/$/, "") + "/v1/editions", { method: "POST", body: state.text, headers, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", mode: "cors", redirect: "error" });
      body = await res.json().catch(() => ({}));
    } catch (e) {
      show(out, "bad", "The server could not be reached. Nothing is known to have changed. Sending the same file again is always safe.");
      $("dry").disabled = false; $("go").disabled = !$("confirm").checked;
      return;
    }
    const w = WORDS[body.status];
    let text, cls;
    if (w && res.ok) {
      cls = w[0]; text = w[1];
      if (body.status === "accepted") text = body.published ? "Accepted and published (feed version " + body.feed_version + ")." : "Accepted. Publishing to the feed is pending and will be retried automatically; the previous feed stays live until then.";
      if (body.status === "already_accepted" && body.pending) text = "Already accepted; publishing is still pending and is retried automatically.";
      if (body.status === "already_accepted" && body.superseded) { cls = "warn"; text = "This edition was accepted earlier but has since been replaced or withdrawn. Nothing was changed. To publish it again, sign it again in News Admin."; }
    } else {
      cls = "bad";
      text = CODES[body.code] || ("Refused (HTTP " + res.status + ")" + (body.message ? ": " + body.message : "."));
      if (body.problems && body.problems.length) text += "\n- " + body.problems.join("\n- ");
    }
    show(out, cls, text);
    $("dry").disabled = false;
    $("go").disabled = !$("confirm").checked || body.status === "accepted" || body.status === "already_accepted";
  }

  async function status() {
    const out = $("status-out");
    show(out, "warn", "Asking the server...");
    try {
      const res = await fetch(CONFIG.submit_url.replace(/\/$/, "") + "/v1/status", { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", mode: "cors", redirect: "error" });
      const b = await res.json();
      if (!b.configured) return show(out, "bad", "Server: not configured.");
      if (b.state !== "ready") return show(out, "warn", "Publishing: " + (b.publishing_enabled ? "ON" : "off") + "\nLedger: " + b.state + (b.error ? "\n" + b.error : ""));
      const lines = [
        "Publishing: " + (b.publishing_enabled ? "ON" : "off"),
        "Ledger: " + b.state,
        "Last accepted sequence: " + b.last_sequence,
        "Feed version: " + b.published_version + (b.pending ? " (version " + b.feed_version + " pending)" : ""),
        "Editions in the 30-day feed: " + b.active_editions,
        "Last published: " + (b.published_at || "never"),
        "Public feed: " + (b.feed_url || "not set"),
        "Pages deployments this month: " + b.deployments_this_month + " (" + b.deployment_budget_left + " left)",
      ];
      if (b.superseded_deployments_pending_deletion) lines.push("Old deployments still to delete: " + b.superseded_deployments_pending_deletion);
      if (b.last_error) lines.push("Last error: " + b.last_error);
      if (b.warning) lines.push("Warning: " + b.warning);
      show(out, b.last_error || b.pending || b.state !== "ready" ? "warn" : "ok", lines.join("\n"));
    } catch (e) { show(out, "bad", "The server could not be reached."); }
  }

  // clear the chooser after reading, so choosing the same file again (e.g. to resend it) is noticed
  $("file").addEventListener("change", (ev) => { const f = ev.target.files[0]; load(f).finally(() => { ev.target.value = ""; }); });
  const drop = $("drop");
  drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (ev) => { ev.preventDefault(); drop.classList.remove("over"); load(ev.dataTransfer.files[0]); });
  $("confirm").addEventListener("change", () => { $("go").disabled = !($("confirm").checked && configured && state.text); });
  $("dry").addEventListener("click", () => submit(true));
  $("go").addEventListener("click", () => submit(false));
  $("status").addEventListener("click", status);
  $("status").disabled = !configured;
})();
