/*
 * TEST ONLY. An in-memory stand-in for the parts of Cloudflare the ledger talks to:
 *   - the Pages Direct Upload API (project, upload-token, assets check-missing/upload/upsert-hashes, deployments create/delete)
 *   - the public <project>.pages.dev site serving the production deployment (with _headers and 404.html)
 * It enforces what we rely on: bearer-token auth, upload JWT, content-addressed uploads whose keys must equal the
 * Pages/Wrangler asset hash, manifests that only reference uploaded hashes, and that the production deployment cannot be deleted.
 * Used by the Worker tests (inside workerd) and by the end-to-end test (tools/fake-cloudflare-server.mjs). Web APIs only.
 */
import { pagesAssetHash } from "../shared/blake3.js";

const EXT = { "application/json": "json", "text/html": "html" };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (result) => json(200, { success: true, errors: [], messages: [], result });
const err = (status, code, message) => json(status, { success: false, errors: [{ code, message }], messages: [], result: null });

export function createFakeCloudflare({ accountId, project, token }) {
  const assets = new Map();                 // hash -> { bytes, contentType }
  const deployments = new Map();            // id -> { manifest, headers, created }
  const jwts = new Set();
  const state = { production: null, failures: {}, calls: [] };
  let counter = 0;

  function failing(op) {
    const n = state.failures[op] || 0;
    if (n > 0) { state.failures[op] = n - 1; return true; }
    return false;
  }
  const bearer = (req) => (req.headers.get("authorization") || "").replace(/^Bearer /, "");

  async function handleApi(req) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    state.calls.push(m + " " + p);
    const projectBase = "/accounts/" + accountId + "/pages/projects/" + project;
    if (p.startsWith("/accounts/")) {
      if (bearer(req) !== token) return err(403, 10000, "Authentication error");
      if (!p.startsWith(projectBase)) return err(404, 8000007, "Project not found");
      const rest = p.slice(projectBase.length);
      if (rest === "" && m === "GET") {
        if (failing("project")) return err(500, 8000000, "internal");
        return ok({ name: project, canonical_deployment: state.production ? { id: state.production } : null });
      }
      if (rest === "/upload-token" && m === "GET") {
        if (failing("token")) return err(500, 8000000, "internal");
        const jwt = "jwt-" + (++counter) + "-" + crypto.randomUUID(); jwts.add(jwt); return ok({ jwt });
      }
      if (rest === "/deployments" && m === "POST") {
        if (failing("deploy")) return err(500, 8000000, "internal");
        const form = await req.formData();
        let manifest;
        try { manifest = JSON.parse(form.get("manifest")); } catch (e) { return err(400, 8000096, "bad manifest"); }
        for (const [path, hash] of Object.entries(manifest)) if (!assets.has(hash)) return err(400, 8000096, "asset not uploaded: " + path);
        if (form.has("branch")) return err(400, 1, "this fake expects production deployments (no branch)");
        const h = form.get("_headers");
        const id = crypto.randomUUID();
        deployments.set(id, { manifest, headers: h ? await h.text() : "", created: Date.now() });
        state.production = id;
        return ok({ id, url: "https://" + id.slice(0, 8) + "." + project + ".pages.dev", environment: "production" });
      }
      const dm = /^\/deployments\/([0-9a-f-]+)$/.exec(rest);
      if (dm && m === "DELETE") {
        if (failing("delete")) return err(500, 8000000, "internal");
        if (!deployments.has(dm[1])) return err(404, 8000009, "deployment not found");
        if (dm[1] === state.production) return err(400, 8000034, "cannot delete the active production deployment");
        deployments.delete(dm[1]); return ok(null);
      }
      return err(404, 7003, "no route");
    }
    if (p.startsWith("/pages/assets/")) {
      if (!jwts.has(bearer(req))) return err(401, 8000013, "invalid upload JWT");
      const body = await req.json();
      if (p === "/pages/assets/check-missing" && m === "POST") return ok(body.hashes.filter((h) => !assets.has(h)));
      if (p === "/pages/assets/upsert-hashes" && m === "POST") return ok(true);
      if (p === "/pages/assets/upload" && m === "POST") {
        if (failing("upload")) return err(500, 8000000, "internal");
        for (const f of body) {
          const bytes = Uint8Array.from(atob(f.value), (c) => c.charCodeAt(0));
          const ext = EXT[f.metadata && f.metadata.contentType];
          if (!ext || pagesAssetHash(bytes, ext) !== f.key) return err(400, 8000098, "hash does not match the content");
          assets.set(f.key, { bytes, contentType: f.metadata.contentType });
        }
        return ok({ successful_key_count: body.length });
      }
    }
    return err(404, 7003, "no route");
  }

  /* the public site (production deployment, or a specific one by id) */
  function serve(deploymentId, req) {
    const url = new URL(req.url), d = deployments.get(deploymentId);
    if (!d) return new Response("deployment not found", { status: 404 });
    const path = decodeURIComponent(url.pathname);
    const headers = new Headers();
    // apply _headers rules (only the simple "/prefix/*" and exact forms this project uses)
    let match = false;
    for (const line of d.headers.split("\n")) {
      if (!line.startsWith(" ") && line.trim()) { const pat = line.trim(); match = pat.endsWith("/*") ? path.startsWith(pat.slice(0, -1)) : path === pat; continue; }
      if (match && line.trim()) { const i = line.indexOf(":"); headers.append(line.slice(0, i).trim(), line.slice(i + 1).trim()); }
    }
    const hash = d.manifest[path];
    if (hash) { const a = assets.get(hash); headers.set("content-type", a.contentType); return new Response(a.bytes, { status: 200, headers }); }
    const nf = d.manifest["/404.html"];
    if (nf) { headers.set("content-type", "text/html"); return new Response(assets.get(nf).bytes, { status: 404, headers }); }
    headers.set("content-type", "text/html");
    return new Response("<html>single-page fallback</html>", { status: 200, headers });     // what Pages does without a 404.html
  }
  const handleSite = (req) => (state.production ? serve(state.production, req) : new Response("no deployment", { status: 404 }));

  return {
    state, deployments, assets, handleApi, handleSite, serve,
    fail(op, times = 1) { state.failures[op] = times; },
    /* text of a file in the production deployment, or null */
    async read(path) { const r = handleSite(new Request("https://site.invalid/" + path)); return r.status === 200 ? await r.text() : null; },
    /* deploy arbitrary files directly (simulates a change made outside the ledger) */
    async outsideDeploy(files) {
      const manifest = {};
      for (const [path, text, contentType] of files) { const bytes = new TextEncoder().encode(text); const h = pagesAssetHash(bytes, EXT[contentType]); assets.set(h, { bytes, contentType }); manifest["/" + path] = h; }
      const id = crypto.randomUUID(); deployments.set(id, { manifest, headers: "", created: Date.now() }); state.production = id; return id;
    },
    reset() { assets.clear(); deployments.clear(); jwts.clear(); state.production = null; state.failures = {}; state.calls = []; },
  };
}
