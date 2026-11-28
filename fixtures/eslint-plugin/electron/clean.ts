import { BrowserWindow, app, type BrowserWindowConstructorOptions } from "electron";
import { fileURLToPath } from "node:url";
import { BrowserWindow as FakeWindow } from "./testing.js";
import { createRequire } from "node:module";

const preload = fileURLToPath(new URL("preload.cjs", import.meta.url));

export function openWindow(): BrowserWindow {
  return new BrowserWindow({
    webPreferences: {
      preload,
      contextIsolation: true as const,
      nodeIntegration: false,
      sandbox: true,
    },
  });
}

export function openDefaultWindow(): BrowserWindow {
  return new BrowserWindow({ width: 640, height: 480 });
}

export function openFake(): FakeWindow {
  return new FakeWindow({ webPreferences: { nodeIntegration: true } });
}

export function openFrom(options: BrowserWindowConstructorOptions): BrowserWindow {
  return new BrowserWindow(options);
}

export const payments = { sandbox: false };

app.on("window-all-closed", () => app.quit());

const load = createRequire(import.meta.url);
const { BrowserWindow: LocalWindow } = load("./window.cjs");

export const local = new LocalWindow({ webPreferences: { sandbox: false } });

export function denyPopups(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({
    action: "deny",
    overrideBrowserWindowOptions: { webPreferences: { nodeIntegration: true } },
  }));
}
