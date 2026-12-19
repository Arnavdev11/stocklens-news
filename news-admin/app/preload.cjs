// Preload (sandboxed). Exposes exactly one function to the page: newsAdmin.call(channel, payload), for a fixed list of
// channels. No Node, no ipcRenderer, no file paths, no events are exposed. The main process validates everything again.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = new Set([
  "app:status", "vault:create", "vault:open", "vault:lock", "vault:change-password", "vault:backup", "vault:restore", "vault:migrate-web", "vault:check", "vault:check-file",
  "key:create", "key:rotate", "key:export-trusted", "import:docx", "import:sheet", "import:paste", "item:add", "items:list", "item:update",
  "item:approve", "item:unapprove", "item:reject", "item:restore", "edition:preview", "edition:sign", "edition:withdraw", "editions:list",
  "edition:save-copy", "batches:list",
]);

contextBridge.exposeInMainWorld("newsAdmin", Object.freeze({
  call(channel, payload) {
    if (typeof channel !== "string" || !CHANNELS.has(channel)) return Promise.resolve({ ok: false, error: "refused" });
    return ipcRenderer.invoke(channel, payload === undefined ? {} : payload);
  },
}));
