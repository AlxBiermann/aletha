// Renderer crossing every boundary once: Node.js (electron-renderer-no-node), Electron
// (electron-renderer-no-electron), main-process code (electron-renderer-no-main) and the preload
// script (electron-renderer-no-preload).
import { readFileSync } from "node:fs";
import { ipcRenderer } from "electron";
import { createWindow } from "../main/window.js";
import preload from "../preload/index.cjs";

export const crossings = [readFileSync, ipcRenderer, createWindow, preload];
