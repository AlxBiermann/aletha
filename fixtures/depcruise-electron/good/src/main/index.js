// Main process: Node.js and Electron's main-process modules are at home here.
import { BrowserWindow, app, ipcMain } from "electron";
import { join } from "node:path";
import { VERSION_CHANNEL } from "../shared/channels.js";

export function createWindow() {
  ipcMain.handle(VERSION_CHANNEL, () => app.getVersion());
  return new BrowserWindow({
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), sandbox: true },
  });
}
