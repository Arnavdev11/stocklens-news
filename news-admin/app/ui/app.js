// News Admin page logic. Runs in the sandboxed renderer: no Node, no network. Talks to the main process only through
// window.newsAdmin.call(channel, payload). Everything displayed is set with textContent / DOM nodes, never as HTML markup.
"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  const CATS = [["order-wins", "Order Wins"], ["acquisitions", "Acquisitions"], ["mergers-jvs", "Mergers & JVs"], ["fundraising", "Fundraising"], ["management-changes", "Management Changes"], ["credit-ratings", "Credit Ratings"]];
  const RIGHTS = [["needs-check", "needs-check (not reviewed)"], ["own-wording", "own-wording"], ["public-filing", "public-filing"], ["licensed", "licensed"], ["not-cleared", "not-cleared"]];
  let status = null, busy = false;

  function el(tag, text, cls) { const n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = String(text); if (cls) n.className = cls; return n; }
  function opt(sel, pairs, value) { sel.textContent = ""; for (const [v, t] of pairs) { const o = el("option", t); o.value = v; sel.appendChild(o); } if (value !== undefined) sel.value = value; }
  function msg(text, kind) { const m = $("message"); m.textContent = text; m.className = "message " + (kind || "info"); if (kind !== "bad") setTimeout(() => { if (m.textContent === text) m.className = "message hidden"; }, 6000); }
  function clearMsg() { $("message").className = "message hidden"; }

  async function call(channel, payload, okText) {
    if (busy) return null;
    busy = true; document.body.style.cursor = "progress";
    try {
      const r = await window.newsAdmin.call(channel, payload || {});
      if (!r || !r.ok) { msg((r && r.error) || "Refused.", "bad"); return null; }
      if (okText) msg(okText, "ok");
      return r.data;
    } finally { busy = false; document.body.style.cursor = ""; }
  }

  // ------------------------------------------------------------------------------------------------ status / tabs
  async function refreshStatus(s) {
    status = s || (await call("app:status"));
    if (!status) return;
    const open = status.unlocked;
    $("status-line").textContent = !status.vault_exists ? "No vault yet" : !open ? "Vault locked" :
      "Vault open" + (status.summary.signing_key ? " - signing key " + status.summary.signing_key.key_id + (status.summary.signing_key.test_key ? " - TEST KEY: never use for real news" : "") : " - no signing key") + " - " + status.summary.items + " items, " + status.summary.approved + " approved, " + status.summary.editions + " signed editions";
    $("vault-none").classList.toggle("hidden", status.vault_exists);
    $("vault-locked").classList.toggle("hidden", !status.vault_exists || open);
    $("vault-open").classList.toggle("hidden", !open);
    $("vault-check").classList.toggle("hidden", false);
    for (const b of document.querySelectorAll("#tabs button")) b.disabled = b.dataset.tab !== "vault" && !open;
    if (!open) { showTab("vault"); return; }
    $("data-dir").textContent = status.data_dir;
    $("idle-min").textContent = status.idle_lock_minutes;
    const k = status.summary.signing_key, facts = $("key-facts");
    facts.textContent = "";
    $("key-none").classList.toggle("hidden", !!k);
    if (k) for (const [a, b] of [["Key id", k.key_id], ["Created", k.created_at], ["Last sequence", status.summary.last_sequence], ["Retired keys", status.summary.retired_keys.map((r) => r.key_id).join(", ") || "none"], ...(k.test_key ? [["Use", "TEST ONLY - this is a known test key; never put it in NEWS_TRUSTED_KEYS or sign real news with it"]] : [])]) { facts.appendChild(el("dt", a)); facts.appendChild(el("dd", b)); }
    $("trusted").value = status.trusted_keys || "";
    for (const id of ["imp-date", "rev-date", "ed-date"]) if (!$(id).value) $(id).value = status.today;
  }
  function showTab(name) {
    for (const b of document.querySelectorAll("#tabs button")) b.classList.toggle("active", b.dataset.tab === name);
    for (const s of document.querySelectorAll("section.tab")) s.classList.toggle("hidden", s.id !== "tab-" + name);
    clearMsg();
    if (name === "review") loadReview();
    if (name === "history") loadHistory();
  }
  for (const b of document.querySelectorAll("#tabs button")) b.addEventListener("click", () => { if (!b.disabled) showTab(b.dataset.tab); });

  // ------------------------------------------------------------------------------------------------ vault
  const pw = (id) => { const v = $(id).value; $(id).value = ""; return v; };
  $("create-btn").addEventListener("click", async () => { const s = await call("vault:create", { password: pw("create-pw"), confirm: pw("create-pw2") }, "Vault and signing key created."); if (s) refreshStatus(s); });
  $("open-btn").addEventListener("click", async () => { const s = await call("vault:open", { password: pw("open-pw") }); if (s) { refreshStatus(s); clearMsg(); } });
  $("open-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") $("open-btn").click(); });
  $("lock-btn").addEventListener("click", async () => { const s = await call("vault:lock"); if (s) refreshStatus(s); });
  $("migrate-btn").addEventListener("click", async () => { const r = await call("vault:migrate-web", { password: pw("migrate-pw") }); if (r && r.migrated) { msg("Migrated. Signing key " + r.key_id + " kept.", "ok"); refreshStatus(r.status); } });
  for (const n of ["0", "1"]) $("restore-btn-" + n).addEventListener("click", async () => {
    const r = await call("vault:restore", { password: pw("restore-pw-" + n) });
    if (r && r.restored) { msg("Restored from " + r.file + (r.previous_kept_as ? ". The previous vault was kept as " + r.previous_kept_as + "." : "."), "ok"); refreshStatus(r.status); }
  });
  $("backup-btn").addEventListener("click", async () => { const r = await call("vault:backup"); if (r && r.saved) msg("Encrypted backup saved as " + r.file + ". It opens only with the vault password.", "ok"); });
  $("key-create-btn").addEventListener("click", async () => { const s = await call("key:create", {}, "Signing key created."); if (s) refreshStatus(s); });
  $("export-trusted-btn").addEventListener("click", async () => { const r = await call("key:export-trusted"); if (r && r.saved) msg("Saved " + r.file + " (public keys only).", "ok"); });
  $("rotate-btn").addEventListener("click", async () => {
    const s = await call("key:rotate", { password: pw("rotate-pw"), confirm_text: $("rotate-confirm").value.trim() }, "Signing key rotated. Update NEWS_TRUSTED_KEYS and rebuild the Sender before sending new editions.");
    $("rotate-confirm").value = ""; if (s) refreshStatus(s);
  });
  $("pw-btn").addEventListener("click", async () => { const s = await call("vault:change-password", { current: pw("pw-cur"), next: pw("pw-new"), confirm: pw("pw-new2") }, "Password changed."); if (s) refreshStatus(s); });

  // read-only vault diagnostics
  function checkRows(rows) {
    const t = el("table"), hr = el("tr");
    for (const c of ["File", "Last saved (inside the file)", "Password-lock ID", "Size", "Status"]) hr.appendChild(el("th", c));
    t.appendChild(hr);
    for (const r of rows) {
      const tr = el("tr");
      for (const c of [r.name || r.file, r.last_saved || "-", r.lock_id || "-", r.bytes !== undefined ? r.bytes + " bytes" : "-", r.ok ? r.format + " v" + r.version + ", " + r.kdf : "NOT readable: " + r.problem]) tr.appendChild(el("td", c));
      t.appendChild(tr);
    }
    return t;
  }
  $("check-btn").addEventListener("click", async () => {
    const r = await call("vault:check"); if (!r) return;
    const out = $("check-out"); out.textContent = "";
    out.appendChild(el("p", "Data folder: " + r.data_dir, "small"));
    out.appendChild(r.files.length ? checkRows(r.files) : el("p", "No vault files in the data folder."));
  });
  $("check-file-btn").addEventListener("click", async () => {
    const r = await call("vault:check-file"); if (!r || !r.checked) return;
    $("check-out").appendChild(checkRows([r]));
  });

  // ------------------------------------------------------------------------------------------------ import
  opt($("imp-cat"), CATS, "order-wins");
  function showReport(r, title) {
    const box = $("imp-report"); box.textContent = ""; box.classList.remove("hidden");
    box.appendChild(el("h3", title));
    const b = r.batch;
    box.appendChild(el("p", r.added + " item(s) imported as drafts for " + b.edition_date + (r.batch_category ? " in \"" + r.batch_category + "\"" : "") + ". " + b.counts.held_back + " held back. Every item starts as \"needs-check\" for rights."));
    const section = (label, list, cls) => { if (!list.length) return; box.appendChild(el("h3", label)); const ul = el("ul", null, cls); for (const t of list) ul.appendChild(el("li", t)); box.appendChild(ul); };
    section("Problems (not imported)", b.report.problems, "blocks");
    section("Notes", b.report.notes, "notes");
    section("Held back (Expansion / Capex, Other news) - not imported", b.report.held_back.map((h) => h.label + ": " + h.text), "warnings");
    const go = el("button", "Review these items"); go.addEventListener("click", () => { $("rev-date").value = b.edition_date; $("rev-status").value = ""; showTab("review"); });
    box.appendChild(go);
  }
  $("imp-docx-btn").addEventListener("click", async () => {
    const r = await call("import:docx", { edition_date: $("imp-docx-usedate").checked ? $("imp-date").value || null : null });
    if (r && r.imported) { showReport(r, "Imported " + r.batch.name); refreshStatus(); }
  });
  $("imp-sheet-btn").addEventListener("click", async () => {
    const r = await call("import:sheet", { category: $("imp-cat").value, edition_date: $("imp-date").value });
    if (r && r.imported) { showReport(r, "Imported " + r.batch.name); refreshStatus(); }
  });
  $("imp-paste-btn").addEventListener("click", async () => {
    const r = await call("import:paste", { category: $("imp-cat").value, edition_date: $("imp-date").value, text: $("imp-paste").value });
    if (r && r.imported) { $("imp-paste").value = ""; showReport(r, "Imported pasted text"); refreshStatus(); }
  });
  $("imp-one-btn").addEventListener("click", async () => {
    const r = await call("item:add", { category: $("imp-cat").value, edition_date: $("imp-date").value, text: $("imp-one").value });
    if (r) { $("imp-one").value = ""; showReport(r, "Added one item"); refreshStatus(); }
  });

  // ------------------------------------------------------------------------------------------------ review
  $("rev-refresh").addEventListener("click", loadReview);
  $("rev-date").addEventListener("change", loadReview);
  $("rev-status").addEventListener("change", loadReview);
  async function loadReview() {
    const items = await call("items:list", { edition_date: $("rev-date").value || null, status: $("rev-status").value || null });
    if (!items) return;
    const list = $("rev-list"); list.textContent = "";
    $("rev-count").textContent = items.length + " item(s)";
    for (const it of items) list.appendChild(itemCard(it));
  }
  function field(label, node) { const l = el("label", label); l.appendChild(node); return l; }
  function itemCard(it) {
    const card = el("div", null, "card item " + it.status + (it.blocks.length && it.status === "draft" ? " blocked" : ""));
    card.dataset.id = it.id;
    const head = el("div", null, "head");
    head.appendChild(el("span", it.category_label + " - " + it.edition_date + " - from " + it.source_kind + (it.signed_in.length ? " - signed in " + it.signed_in.join(", ") : "")));
    head.appendChild(el("span", it.status, "badge " + it.status));
    card.appendChild(head);
    const locked = it.status === "approved";
    const text = el("textarea"); text.rows = 2; text.value = it.text; text.disabled = locked; text.className = "f-text";
    card.appendChild(text);
    const grid = el("div", null, "fields");
    const cat = el("select"); opt(cat, CATS, it.category); cat.disabled = locked;
    const company = el("input"); company.value = it.company || ""; company.placeholder = "optional"; company.disabled = locked;
    const sym = el("input"); sym.value = it.nse_symbol || ""; sym.placeholder = "optional"; sym.disabled = locked;
    const src = el("input"); src.value = it.source_ref || ""; src.placeholder = "optional"; src.disabled = locked;
    const rights = el("select"); opt(rights, RIGHTS, it.rights); rights.disabled = locked; rights.className = "f-rights";
    const evid = el("input"); evid.value = it.licence_evidence || ""; evid.placeholder = "licence / permission evidence"; evid.disabled = locked;
    const date = el("input"); date.type = "date"; date.value = it.edition_date; date.disabled = locked;
    for (const [l, n] of [["Category", cat], ["Company (optional)", company], ["NSE symbol", sym], ["Source reference", src], ["Rights", rights], ["Licence evidence (for licensed)", evid], ["Edition date", date]]) grid.appendChild(field(l, n));
    card.appendChild(grid);
    const ex = el("details"); ex.appendChild(el("summary", "Source excerpt (optional: paste the filing's own wording to check that yours is independent)"));
    const exText = el("textarea"); exText.rows = 3; exText.value = it.source_excerpt || ""; exText.disabled = locked; ex.appendChild(exText); card.appendChild(ex);
    if (it.text !== it.imported_text) card.appendChild(el("p", "Imported wording: " + it.imported_text, "small"));
    const list = (arr, cls) => { if (!arr.length) return; const ul = el("ul", null, cls); for (const t of arr) ul.appendChild(el("li", t)); card.appendChild(ul); };
    if (it.status !== "rejected") list(it.blocks, "blocks");
    list(it.warnings, "warnings"); list(it.notes, "notes");
    const row = el("div", null, "row");
    const btn = (label, fn, cls) => { const b = el("button", label, cls); b.addEventListener("click", fn); row.appendChild(b); return b; };
    const replace = (v) => { if (v) card.replaceWith(itemCard(v)); refreshStatus(); };
    if (!locked && it.status !== "rejected") btn("Save", async () => replace(await call("item:update", { id: it.id, fields: {
      text: text.value, category: cat.value, edition_date: date.value, company: company.value || null, nse_symbol: sym.value || null, source_ref: src.value || null,
      rights: rights.value, licence_evidence: evid.value || null, source_excerpt: exText.value || null } }, "Saved.")));
    if (it.status === "draft") btn("Approve", async () => {
      const saved = await call("item:update", { id: it.id, fields: { text: text.value, category: cat.value, edition_date: date.value, company: company.value || null, nse_symbol: sym.value || null,
        source_ref: src.value || null, rights: rights.value, licence_evidence: evid.value || null, source_excerpt: exText.value || null } });
      if (!saved) return;
      const v = await call("item:approve", { id: it.id }, "Approved.");
      replace(v || saved);
    }, "primary");
    if (it.status === "approved") btn("Un-approve", async () => replace(await call("item:unapprove", { id: it.id })));
    if (it.status !== "rejected") btn("Reject", async () => replace(await call("item:reject", { id: it.id })));
    else btn("Restore", async () => replace(await call("item:restore", { id: it.id })));
    card.appendChild(row);
    return card;
  }

  // ------------------------------------------------------------------------------------------------ edition
  $("ed-preview-btn").addEventListener("click", preview);
  async function preview() {
    const p = await call("edition:preview", { edition_date: $("ed-date").value });
    if (!p) return;
    const box = $("ed-preview"); box.textContent = ""; box.classList.remove("hidden");
    box.appendChild(el("h2", "Edition " + p.edition_date));
    const t = el("table"); for (const c of p.counts) { const tr = el("tr"); tr.appendChild(el("td", c.label)); tr.appendChild(el("td", c.count)); t.appendChild(tr); } box.appendChild(t);
    for (const [k, label] of CATS) {
      const items = p.items.filter((x) => x.category === k);
      if (!items.length) continue;
      box.appendChild(el("h3", label)); const ol = el("ol", null, "ed"); for (const it of items) ol.appendChild(el("li", it.text)); box.appendChild(ol);
    }
    const facts = el("dl", null, "facts");
    for (const [a, b] of [["Signing key", p.key_id || "none"], ["Next sequence", p.next_sequence], ["document_sha256", p.document_sha256 || "-"], ["Already signed for this date", p.signed.map((e) => e.action + " " + e.sequence).join(", ") || "nothing"]]) { facts.appendChild(el("dt", a)); facts.appendChild(el("dd", b)); }
    box.appendChild(facts);
    const lst = (arr, cls) => { if (!arr.length) return; const ul = el("ul", null, cls); for (const x of arr) ul.appendChild(el("li", x)); box.appendChild(ul); };
    lst(p.problems, "blocks"); lst(p.warnings, "warnings");
    const conf = el("label", null, "inline"); const cb = el("input"); cb.type = "checkbox"; conf.appendChild(cb); conf.appendChild(el("span", " I have checked these items and want this edition signed."));
    box.appendChild(conf);
    const sign = el("button", "Sign and save edition file...", "primary"); sign.disabled = true;
    cb.addEventListener("change", () => { sign.disabled = !cb.checked || p.problems.length > 0; });
    sign.addEventListener("click", async () => {
      const r = await call("edition:sign", { edition_date: p.edition_date, confirm: true });
      if (r && r.signed) { msg("Signed edition " + r.sequence + " (" + r.items + " items) saved as " + r.file + ". Send it with the Sender page.", "ok"); refreshStatus(); preview(); }
    });
    box.appendChild(sign);
  }
  $("ed-withdraw-btn").addEventListener("click", async () => {
    const r = await call("edition:withdraw", { edition_date: $("ed-date").value, confirm_text: $("ed-withdraw-confirm").value.trim() });
    $("ed-withdraw-confirm").value = "";
    if (r && r.signed) { msg("Withdrawal " + r.sequence + " saved as " + r.file + ". Send it with the Sender page.", "ok"); refreshStatus(); }
  });

  // ------------------------------------------------------------------------------------------------ history
  async function loadHistory() {
    const eds = await call("editions:list"); const bs = await call("batches:list");
    const h = $("hist-editions"); h.textContent = "";
    if (eds) {
      const t = el("table"); const hr = el("tr"); for (const c of ["Sequence", "Action", "Edition date", "Signed at", "Items", "Key", ""]) hr.appendChild(el("th", c)); t.appendChild(hr);
      for (const e of eds) {
        const tr = el("tr"); for (const c of [e.sequence, e.action, e.edition_date, e.signed_at, e.count, e.key_id]) tr.appendChild(el("td", c));
        const td = el("td"); const b = el("button", "Save copy..."); b.addEventListener("click", async () => { const r = await call("edition:save-copy", { sequence: e.sequence }); if (r && r.saved) msg("Saved " + r.file + ".", "ok"); }); td.appendChild(b); tr.appendChild(td);
        t.appendChild(tr);
      }
      h.appendChild(eds.length ? t : el("p", "Nothing signed yet.", "small"));
    }
    const hb = $("hist-batches"); hb.textContent = "";
    if (bs) {
      const t = el("table"); const hr = el("tr"); for (const c of ["Imported", "Source", "File", "Edition date", "Items", "Held back", "Problems"]) hr.appendChild(el("th", c)); t.appendChild(hr);
      for (const b of bs) { const tr = el("tr"); for (const c of [b.imported_at, b.kind, b.name, b.edition_date, b.counts.imported, b.counts.held_back, b.counts.problems]) tr.appendChild(el("td", c)); t.appendChild(tr); }
      hb.appendChild(bs.length ? t : el("p", "No imports yet.", "small"));
    }
  }

  refreshStatus();
})();
