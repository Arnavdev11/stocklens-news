// Signing keys that exist only for TESTING. None of them may ever be trusted in production: tools/render-wrangler.mjs refuses to
// render a Worker configuration that lists one, and the website repository keeps the same list (news_feed/edition_feed.py).
// A key id is "k_" + the first 16 hex digits of SHA-256(public key), so an id identifies exactly one public key.
//
// RULE (tests/repo.test.js): every key id committed anywhere in this repository must be listed here. Production key ids are
// never committed: the production public key list lives only in the GitHub environment variable NEWS_TRUSTED_KEYS.
// When a new test vault or test kit is made, add its key ids here BEFORE committing anything that names them.
export const KNOWN_TEST_KEYS = Object.freeze({
  k_ff67c915e6b1ec5a: "Windows isolated test kit NewsAdminTestKit(-12c8838): NewsAdmin-TEST-vault.vault / EXPECTED-trusted-keys.json",
  k_4454734b0af33266: "Windows isolated test kit: the deliberately WRONG key of Sender-WRONG-key.html",
  k_b4d2335616e22447: "news-admin/test/fixtures/prev-build-0.2.0-vault.txt (published test password)",
  k_a9c01a956cfd0deb: "news-admin/test/fixtures/web-vault-v1.txt (published test password)",
  k_b23562049910c864: "the owner's Edge-test key of the earlier web News Admin (website repository, test vault)",
  k_8dc556063a5a003e: "website tests/fixtures/news_feed trust-test-key-A (throwaway)",
  k_7171f8643f373959: "website tests/fixtures/news_feed trust-test-key-B (throwaway)",
  k_0000000000000000: "placeholder used in tests",
});

/* -> the problems with a trusted key list for PRODUCTION use ([] = none) */
export function testKeyProblems(list) {
  const bad = (Array.isArray(list) ? list : []).filter((k) => k && Object.hasOwn(KNOWN_TEST_KEYS, k.key_id));
  return bad.map((k) => k.key_id + " is a TEST key (" + KNOWN_TEST_KEYS[k.key_id] + "): never trust it in production");
}
