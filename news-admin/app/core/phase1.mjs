// The Phase 1 edition format, used unchanged. In the repository this re-exports ../../../shared/edition.js (Phase 1, frozen);
// the build script (scripts/stage.mjs) copies that file into the packaged app and rewrites this one line to point at the copy.
export * from "../../../shared/edition.js";
