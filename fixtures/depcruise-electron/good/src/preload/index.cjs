// Preload script: the page's only bridge to the main process, through `contextBridge`. Source for a
// bundler (electron-vite): a sandboxed preload's own `require` loads only `electron`, so the
// bundler inlines `../shared/channels.js`.
const { contextBridge, ipcRenderer } = require("electron");
const { VERSION_CHANNEL } = require("../shared/channels.js");

contextBridge.exposeInMainWorld("app", {
  version: () => ipcRenderer.invoke(VERSION_CHANNEL),
});
