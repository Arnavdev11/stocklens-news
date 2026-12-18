// Signing keys that exist only for TESTING (copy of tools/known-test-keys.mjs; test/production-vault.test.mjs keeps them equal).
// News Admin marks a vault whose signing key is one of these as a TEST vault: the status line and the key panel say so, and the
// public key list is offered for saving as TEST-ONLY-trusted-keys.json. The production checks (Worker deploy, website trust file)
// refuse these keys outright; this marking only helps the owner notice early.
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

export function isTestKey(keyId) { return Object.hasOwn(KNOWN_TEST_KEYS, String(keyId)); }
