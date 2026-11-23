// `app.config.mjs` with `electron` counted as a Node.js built-in module, as dependency-cruiser's
// documentation of `builtInModules` suggests for Electron code. The preset's Node.js rules leave
// Electron's modules to `electron-renderer-no-electron`, so the verdicts stay the same.
import app from "./app.config.mjs";

export default {
  ...app,
  options: { ...app.options, builtInModules: { add: ["electron"] } },
};
