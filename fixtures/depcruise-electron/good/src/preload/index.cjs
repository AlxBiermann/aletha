// Preload script: the page's only bridge to the main process, through `contextBridge`.
const { contextBridge, ipcRenderer } = require("electron");
const { VERSION_CHANNEL } = require("../shared/channels.js");

contextBridge.exposeInMainWorld("app", {
  version: () => ipcRenderer.invoke(VERSION_CHANNEL),
});
