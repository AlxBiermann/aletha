import { BrowserWindow, WebContentsView, type WebPreferences } from "electron";
import * as electron from "electron";
import { createRequire } from "node:module";

const isDev = process.env["NODE_ENV"] !== "production";

export function openLegacyWindow(): BrowserWindow {
  return new BrowserWindow({
    width: 800,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: !isDev,
    },
  });
}

const shared = { sandbox: false } satisfies WebPreferences;

export function openToolbar(): WebContentsView {
  return new WebContentsView({ webPreferences: shared });
}

const options = {
  webPreferences: { preload: "preload.js", webSecurity: false as boolean },
};

export function openViewer(): electron.BrowserWindow {
  return new electron.BrowserWindow(options);
}

const { BrowserWindow: Frame } = require("electron");

export const frame = new Frame({ webPreferences: { ["nodeIntegrationInSubFrames"]: true } });

const nodeRequire = createRequire(import.meta.url);
const { BrowserView } = nodeRequire("electron");

export const panel = new BrowserView({ webPreferences: { allowRunningInsecureContent: true } });

export function allowHelp(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({
    action: "allow",
    overrideBrowserWindowOptions: { webPreferences: { nodeIntegrationInWorker: true } },
  }));
}
