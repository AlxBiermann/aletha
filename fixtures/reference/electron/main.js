// Main process of the reference app. One window, locked down: no Node in the page, the page in
// its own context, the renderer sandboxed. The page reaches the main process only through the
// one call the preload exposes (`window.app.version()`, answered here over IPC).
import { BrowserWindow, app, ipcMain, session } from "electron";
import { fileURLToPath, pathToFileURL } from "node:url";

const PRELOAD = fileURLToPath(new URL("preload.cjs", import.meta.url));
const PAGE = fileURLToPath(new URL("index.html", import.meta.url));
const PAGE_URL = pathToFileURL(PAGE).href;

function createWindow() {
  const window = new BrowserWindow({
    width: 640,
    height: 480,
    // `--hidden` opens the window without showing it, for runs without a person watching.
    show: !process.argv.includes("--hidden"),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  return window.loadFile(PAGE);
}

// Answers only the app's own page.
ipcMain.handle("app:version", (event) => {
  if (event.senderFrame?.url !== PAGE_URL) throw new Error("app:version: unknown sender");
  return `Electron ${process.versions.electron}`;
});

// One window is the whole app: closing it quits, on macOS too.
app.on("window-all-closed", () => app.quit());

// Not `await app.whenReady()` at the top level: in an ES module main the ready event waits for
// the module to finish evaluating, so that await never resolves.
app
  .whenReady()
  .then(() => {
    // The page needs no permission (camera, notifications, …): every request is denied.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, grant) =>
      grant(false),
    );
    return createWindow();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
