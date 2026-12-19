#!/usr/bin/env node
// Builds the staging folder used for Electron tests and for packaging. The staging folder is OUTSIDE the repository by default
// (../stocklens-news-admin-build next to the repository folder), so no generated JSON ever lands inside it.
//
//   node news-admin/scripts/stage.mjs [--stage <dir>] [--install]
//
// It: writes package.json (scripts/make-package.mjs), copies news-admin/app and the Phase 1 edition module (read-only use),
// copies the pinned lock file (news-admin/lock/package-lock.txt -> package-lock.json) if present, and with --install runs
// "npm ci" (or "npm install" the first time, after which lock/package-lock.txt should be reviewed and committed).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { packageJson } from "./make-package.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const NA_DIR = path.resolve(HERE, "..");
export const REPO = path.resolve(NA_DIR, "..");
export function defaultStage() { return process.env.NEWS_ADMIN_STAGE || path.resolve(REPO, "..", "stocklens-news-admin-build"); }

export function stage(dir = defaultStage(), { install = false } = {}) {
  if (path.resolve(dir).startsWith(REPO + path.sep)) throw new Error("the staging folder must be outside the repository");
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, "app"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "test-electron"), { recursive: true, force: true });
  fs.cpSync(path.join(NA_DIR, "app"), path.join(dir, "app"), { recursive: true });
  fs.cpSync(path.join(NA_DIR, "test-electron"), path.join(dir, "test-electron"), { recursive: true });
  fs.cpSync(path.join(NA_DIR, "test", "helpers.mjs"), path.join(dir, "test-electron", "helpers.mjs"));
  fs.cpSync(path.join(NA_DIR, "test", "fixtures"), path.join(dir, "test-electron", "fixtures"), { recursive: true });
  // Phase 1 edition module: copied, not modified
  fs.copyFileSync(path.join(REPO, "shared", "edition.js"), path.join(dir, "app", "core", "phase1-edition.mjs"));
  fs.writeFileSync(path.join(dir, "app", "core", "phase1.mjs"), "// staged copy: the Phase 1 edition module, copied unchanged from shared/edition.js\nexport * from \"./phase1-edition.mjs\";\n");
  // helpers import ../app/core/zip.mjs -> same relative layout in the stage
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(packageJson(), null, 2) + "\n");
  const lock = path.join(NA_DIR, "lock", "package-lock.txt");
  if (fs.existsSync(lock)) fs.copyFileSync(lock, path.join(dir, "package-lock.json"));
  if (install) {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    execFileSync(npm, [fs.existsSync(lock) ? "ci" : "install", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit", shell: true });
    // Electron's own download step (verified by its checksums.json); runs even where npm install scripts are disabled
    if (!fs.existsSync(path.join(dir, "node_modules", "electron", "path.txt"))) execFileSync(process.execPath, [path.join(dir, "node_modules", "electron", "install.js")], { cwd: dir, stdio: "inherit" });
    if (!fs.existsSync(lock)) { fs.mkdirSync(path.dirname(lock), { recursive: true }); fs.copyFileSync(path.join(dir, "package-lock.json"), lock); console.log("wrote " + path.relative(REPO, lock) + " - review and commit it"); }
  }
  return dir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--stage");
  const dir = stage(i >= 0 ? path.resolve(args[i + 1]) : defaultStage(), { install: args.includes("--install") });
  console.log("staged: " + dir);
}
