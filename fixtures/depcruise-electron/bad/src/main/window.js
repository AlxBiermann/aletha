// Main process importing renderer code (electron-main-no-renderer); `electron` is allowed here.
import { BrowserWindow } from "electron";
import { TITLE } from "../renderer/view.js";

export function createWindow() {
  return new BrowserWindow({ title: TITLE });
}
