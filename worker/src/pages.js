/*
 * Cloudflare Pages Direct Upload client - the only way the ledger publishes the public feed.
 *
 * Calls (the same sequence Wrangler uses for `wrangler pages deploy`):
 *   GET    {api}/accounts/{acct}/pages/projects/{project}                       current production deployment (change detection)
 *   GET    {api}/accounts/{acct}/pages/projects/{project}/upload-token          short-lived upload JWT
 *   POST   {api}/pages/assets/check-missing        (JWT)                         which file hashes Pages does not have yet
 *   POST   {api}/pages/assets/upload               (JWT)                         upload those files (base64)
 *   POST   {api}/pages/assets/upsert-hashes        (JWT)                         register the hashes
 *   POST   {api}/accounts/{acct}/pages/projects/{project}/deployments          new PRODUCTION deployment: manifest + _headers
 *   DELETE {api}/accounts/{acct}/pages/projects/{project}/deployments/{id}?force=true    remove a superseded deployment
 * The account/project endpoints are authorised with the Worker secret CF_PAGES_TOKEN (Pages: Edit). Only the deployment-create
 * and delete endpoints are in Cloudflare's public API reference; the three /pages/assets endpoints and the upload-token
 * endpoint are those used by Wrangler (see docs/LIMITS.md, "assumptions").
 * Every call has a timeout; any failure throws, and the caller keeps the previous deployment live.
 */
const TIMEOUT_MS = 20000;

export class PagesError extends Error {}

export class PagesClient {
  constructor({ apiBase, accountId, project, token, http }) {
    this.api = apiBase.replace(/\/$/, ""); this.acct = accountId; this.project = project; this.token = token;
    this.http = http || ((u, i) => fetch(u, i));
  }

  async call(path, init, auth, what) {
    const headers = Object.assign({ authorization: "Bearer " + auth }, init.headers || {});
    let res;
    try { res = await this.http(this.api + path, Object.assign({}, init, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "manual" })); }
    catch (e) { throw new PagesError(what + ": network error"); }
    let body = null;
    try { body = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !body || body.success === false) {
      const err = body && Array.isArray(body.errors) && body.errors[0] ? " (" + String(body.errors[0].code || "") + " " + String(body.errors[0].message || "").slice(0, 120) + ")" : "";
      throw new PagesError(what + ": HTTP " + res.status + err);
    }
    return body.result;
  }

  projectPath(rest = "") { return "/accounts/" + this.acct + "/pages/projects/" + this.project + rest; }

  /* id of the current production deployment, or null */
  async productionDeploymentId() {
    const r = await this.call(this.projectPath(), { method: "GET" }, this.token, "read project");
    const d = r && (r.canonical_deployment || r.latest_deployment);
    return d && typeof d.id === "string" ? d.id : null;
  }

  /* files: [{ path, bytes (Uint8Array), hash, contentType }]; headersText: the _headers file. -> { id, url } */
  async deploy(files, headersText) {
    const tok = await this.call(this.projectPath("/upload-token"), { method: "GET" }, this.token, "get upload token");
    const jwt = tok && tok.jwt;
    if (typeof jwt !== "string" || !jwt) throw new PagesError("get upload token: no token returned");
    const hashes = files.map((f) => f.hash);
    const missing = await this.call("/pages/assets/check-missing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes }) }, jwt, "check uploaded files");
    const need = new Set(Array.isArray(missing) ? missing : hashes);
    const upload = files.filter((f) => need.has(f.hash)).map((f) => ({ key: f.hash, value: b64(f.bytes), metadata: { contentType: f.contentType }, base64: true }));
    if (upload.length) await this.call("/pages/assets/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(upload) }, jwt, "upload files");
    await this.call("/pages/assets/upsert-hashes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes }) }, jwt, "register files");
    const form = new FormData();
    form.append("manifest", JSON.stringify(Object.fromEntries(files.map((f) => ["/" + f.path, f.hash]))));
    form.append("_headers", new Blob([headersText], { type: "text/plain" }), "_headers");
    // no "branch": the deployment goes to the project's production branch
    const d = await this.call(this.projectPath("/deployments"), { method: "POST", body: form }, this.token, "create deployment");
    if (!d || typeof d.id !== "string") throw new PagesError("create deployment: no deployment id returned");
    return { id: d.id, url: typeof d.url === "string" ? d.url : null };
  }

  async deleteDeployment(id) {
    if (!/^[0-9a-f-]{8,64}$/i.test(id)) throw new PagesError("delete deployment: bad id");
    await this.call(this.projectPath("/deployments/" + id + "?force=true"), { method: "DELETE" }, this.token, "delete old deployment");
  }
}

function b64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
