// Runs the Worker tests inside Cloudflare's own runtime (workerd, via Miniflare), fully offline.
// A fresh ECDSA P-256 key pair is generated for every test run; its private half exists only in this process and is handed to the
// tests through a test-only binding. No private key is stored in the repository.
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;
const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
const keyId = "k_" + Buffer.from(await subtle.digest("SHA-256", spki)).toString("hex").slice(0, 16);
const jwk = await subtle.exportKey("jwk", pair.privateKey);
const other = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);   // an untrusted key

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TRUSTED_KEYS: JSON.stringify([{ key_id: keyId, public_key: Buffer.from(spki).toString("base64") }]),
          PUBLISHING_ENABLED: "true",
          TEST_SIGNING_JWK: JSON.stringify(jwk),
          TEST_OTHER_JWK: JSON.stringify(await subtle.exportKey("jwk", other.privateKey)),
          TEST_KEY_ID: keyId,
          // Pages settings for tests: loopback addresses (never reachable in production); the ledger's HTTP calls are routed
          // to the in-memory fake in tests/fake-cloudflare.js
          CF_API_BASE: "http://127.0.0.1:8701",
          FEED_URL: "http://127.0.0.1:8702",
          CF_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
          PAGES_PROJECT: "stocklens-news-feed-test",
          CF_PAGES_TOKEN: "test-pages-token-not-a-secret-000000",
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.js"], testTimeout: 30000 },
});
