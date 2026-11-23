// Preload of the reference app: the page's only way to the main process. CommonJS, because a
// sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("app", {
  version: () => ipcRenderer.invoke("app:version"),
});
