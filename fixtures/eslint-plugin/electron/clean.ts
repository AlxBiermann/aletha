import { BrowserWindow, app, type BrowserWindowConstructorOptions } from "electron";
import { fileURLToPath } from "node:url";
import { BrowserWindow as FakeWindow } from "./testing.js";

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
