#!/usr/bin/env node
// TEST ONLY. Serves tests/fake-cloudflare.js over HTTP on 127.0.0.1 for the end-to-end test:
//   API  (stands in for https://api.cloudflare.com/client/v4)  on FAKE_API_PORT
//   site (stands in for https://<project>.pages.dev)            on FAKE_SITE_PORT
// Settings come from the environment: FAKE_ACCOUNT_ID, FAKE_PROJECT, FAKE_TOKEN. Listens on loopback only.
import http from "node:http";
import { createFakeCloudflare } from "../tests/fake-cloudflare.js";

const fake = createFakeCloudflare({ accountId: process.env.FAKE_ACCOUNT_ID, project: process.env.FAKE_PROJECT, token: process.env.FAKE_TOKEN });

function serve(port, handler) {
  http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const request = new Request("http://127.0.0.1:" + port + req.url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" }); res.end("fake server error: " + e.message);
    }
  }).listen(port, "127.0.0.1");
}
serve(+process.env.FAKE_API_PORT, (r) => fake.handleApi(r));
serve(+process.env.FAKE_SITE_PORT, (r) => (new URL(r.url).pathname === "/__deployments" ? Response.json({ count: fake.deployments.size, production: fake.state.production }) : fake.handleSite(r)));
console.log("fake cloudflare listening");
