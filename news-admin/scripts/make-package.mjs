// Generates the News Admin package.json at BUILD time, into the staging folder (never into the repository: the Phase 1
// repository guard allows no extra JSON files, and this keeps it that way). Every dependency version is pinned exactly here.
export const VERSIONS = Object.freeze({
  electron: "45.8.2",
  "electron-builder": "26.18.0",
  "playwright-core": "1.66.0",       // tests only (Electron UI tests); not packaged
  "hash-wasm": "4.12.0",              // tests only (BLAKE3 cross-check lives in Phase 1; kept for parity); not packaged
});
export const APP_VERSION = "0.2.0";

export function packageJson() {
  return {
    name: "stocklens-news-admin",
    productName: "StockLens News Admin",
    version: APP_VERSION,
    private: true,
    description: "Offline News Admin for GetStockLens corporate news: import, review, sign.",
    author: "GetStockLens",
    license: "UNLICENSED",
    main: "app/main.mjs",
    devDependencies: Object.fromEntries(Object.entries(VERSIONS).filter(([k]) => k !== "hash-wasm")),
    build: {
      appId: "in.getstocklens.newsadmin",
      productName: "StockLens News Admin",
      directories: { output: "dist" },
      files: ["app/**/*", "!app/main/selftest.mjs", "package.json"],
      asar: true,
      npmRebuild: false,
      publish: null,                                  // no auto-update channel: updates are only ever installed by hand
      electronFuses: {
        runAsNode: false,                             // the .exe cannot be used as a general Node.js runtime
        enableNodeOptionsEnvironmentVariable: false,  // NODE_OPTIONS is ignored
        enableNodeCliInspectArguments: false,         // --inspect / debugging flags are ignored
        enableEmbeddedAsarIntegrityValidation: true,  // the app archive is checked against the hash embedded in the .exe
        onlyLoadAppFromAsar: true,                    // code is loaded only from that archive
        enableCookieEncryption: true,
        loadBrowserProcessSpecificV8Snapshot: false,
        grantFileProtocolExtraPrivileges: false,      // file:// gets no special powers
      },
      win: {
        target: [{ target: "portable", arch: ["x64"] }],
        requestedExecutionLevel: "asInvoker",         // never asks for administrator rights
        signAndEditExecutable: false,                 // unsigned build (see docs/SECURITY.md: code signing)
      },
      portable: { artifactName: "StockLensNewsAdmin-${version}-portable-x64.exe", requestExecutionLevel: "user" },
      linux: { target: ["dir"] },
    },
  };
}
