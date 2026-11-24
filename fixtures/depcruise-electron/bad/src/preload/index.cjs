// Preload script requiring a Node.js module (electron-preload-no-node) and main-process code
// (electron-preload-no-main); `electron` itself is allowed.
const { contextBridge } = require("electron");
const { basename } = require("node:path");
const { createWindow } = require("../main/window.js");

contextBridge.exposeInMainWorld("app", { basename, createWindow });
