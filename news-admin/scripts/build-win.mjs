#!/usr/bin/env node
// Builds the Windows portable .exe (x64) in the staging folder (outside the repository), then checks the result:
// security fuses, packaged file list (no tests, no self-test, no source maps, no keys), and prints its SHA-256.
//
//   node news-admin/scripts/build-win.mjs [--stage <dir>]
// Works on Windows, and on Linux/macOS without Wine (the executable is not code-signed and its icon/metadata are not edited).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stage, defaultStage } from "./stage.mjs";
import { APP_VERSION } from "./make-package.mjs";

const args = process.argv.slice(2), i = args.indexOf("--stage");
const dir = stage(i >= 0 ? path.resolve(args[i + 1]) : defaultStage(), { install: true });
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
fs.rmSync(path.join(dir, "dist"), { recursive: true, force: true });
execFileSync(npx, ["electron-builder", "--win", "portable", "--x64", "--publish", "never"], { cwd: dir, stdio: "inherit", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" }, shell: true });

const exe = path.join(dir, "dist", "StockLensNewsAdmin-" + APP_VERSION + "-portable-x64.exe");
const unpacked = path.join(dir, "dist", "win-unpacked");
const problems = [];
// 1. fuses, read back from the built Electron executable
const fusesCli = path.join(dir, "node_modules", "@electron", "fuses", "dist", "bin.js");
const appExe = fs.readdirSync(unpacked).find((n) => n.endsWith(".exe"));
const fuses = execFileSync(process.execPath, [fusesCli, "read", "--app", path.join(unpacked, appExe)], { encoding: "utf8" });
for (const [name, want] of [["RunAsNode", "Disabled"], ["EnableNodeOptionsEnvironmentVariable", "Disabled"], ["EnableNodeCliInspectArguments", "Disabled"],
  ["EnableEmbeddedAsarIntegrityValidation", "Enabled"], ["OnlyLoadAppFromAsar", "Enabled"], ["GrantFileProtocolExtraPrivileges", "Disabled"], ["EnableCookieEncryption", "Enabled"]]) {
  if (!new RegExp(name + " is " + want).test(fuses)) problems.push("fuse " + name + " is not " + want);
}
// 2. packaged files
const asarCli = path.join(dir, "node_modules", "@electron", "asar", "bin", "asar.js");
const list = execFileSync(process.execPath, [asarCli, "list", path.join(unpacked, "resources", "app.asar")], { encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
for (const bad of [/selftest/, /test-electron/, /node_modules/, /\.map$/, /fixtures/, /\.vault$/]) if (list.some((f) => bad.test(f))) problems.push("packaged file list contains " + bad);
for (const need of ["/app/main.mjs", "/app/preload.cjs", "/app/ui/index.html", "/app/core/phase1-edition.mjs"]) if (!list.some((f) => f.replace(/\\/g, "/") === need)) problems.push("missing " + need);
const sha = createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
console.log("\n" + fuses.trim());
console.log("\npackaged files: " + list.length);
console.log(problems.length ? "\nBUILD CHECK FAILED:\n- " + problems.join("\n- ") : "\nBUILD CHECK: PASS");
console.log("\n" + exe + "\nSHA-256 " + sha + "  (" + fs.statSync(exe).size + " bytes)");
process.exit(problems.length ? 1 : 0);
