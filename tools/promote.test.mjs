import { describe, expect, it, vi } from "vitest";
import { canonicalModulePaths, foreignImports, main, rolldownWarnings } from "./promote.mjs";

describe("foreignImports", () => {
  it("accepts a bundle that imports only Node builtins", () => {
    const code = [
      "#!/usr/bin/env node",
      'import { EventEmitter } from "node:events";',
      'import fs, { existsSync } from "node:fs";',
      "export {};",
    ].join("\n");
    expect(foreignImports(code)).toEqual([]);
  });

  it("names every import and re-export of a module outside the bundle", () => {
    const code = [
      'import x from "nope-pkg";',
      'import "./side-effect.js";',
      "import {\n  a,\n  b\n} from 'multi-line';",
      'export { y } from "../packages/cli/src/index.ts";',
      'export * from "fs";',
    ].join("\n");
    expect(foreignImports(code)).toEqual([
      "../packages/cli/src/index.ts",
      "./side-effect.js",
      "fs",
      "multi-line",
      "nope-pkg",
    ]);
  });

  it("ignores import types in comments", () => {
    expect(foreignImports('* @typedef { import("./argument.js").Argument } Argument')).toEqual([]);
    expect(foreignImports('  // const x = require("pkg");')).toEqual([]);
  });

  it("accepts dynamic loads of Node builtins only", () => {
    expect(foreignImports('const fs = await import("node:fs");\n__require("node:path");')).toEqual(
      [],
    );
  });

  it("names require, __require and import() of other modules and of computed specifiers", () => {
    const code = [
      'try { mod = __require("optional-pkg"); } catch {}',
      "const m = await import(name);",
      "const r = require('fs');",
      'import { createRequire } from "node:module";',
      "var __require = createRequire(import.meta.url);",
    ].join("\n");
    expect(foreignImports(code)).toEqual([
      "__require(optional-pkg) on line 1",
      "createRequire on line 4",
      "createRequire on line 5",
      "import(<expression>) on line 2",
      "require(fs) on line 3",
    ]);
  });
});

describe("rolldownWarnings", () => {
  it("drops rolldown's progress lines", () => {
    const out = "[log] <DIR>/x.mjs  chunk │ size: 1 kB\n[log]\n\n[success] rolldown v1 Finished\n";
    expect(rolldownWarnings(out)).toBe("");
  });

  it("keeps everything else, such as an unresolved import", () => {
    const out =
      "e.ts (1:14) [UNRESOLVED_IMPORT] Could not resolve 'nope'\n   │ detail\n[success] done";
    expect(rolldownWarnings(out)).toBe(
      "e.ts (1:14) [UNRESOLVED_IMPORT] Could not resolve 'nope'\n   │ detail",
    );
  });
});

describe("canonicalModulePaths", () => {
  it("maps a store path reached through a linked node_modules back into the repo", () => {
    const code = [
      "// ../../../../Users/me/trellis/node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js",
      "// node_modules/.pnpm/commander@15.1.0/node_modules/commander/lib/error.js",
      "// packages/core/src/index.ts",
    ].join("\n");
    expect(canonicalModulePaths(code)).toEqual({
      code: [
        "// node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js",
        "// node_modules/.pnpm/commander@15.1.0/node_modules/commander/lib/error.js",
        "// packages/core/src/index.ts",
      ].join("\n"),
      outside: [],
    });
  });

  it("reports module paths that still leave the repo", () => {
    const code = "// ../elsewhere/src/a.ts\n// /abs/path/b.ts\n// packages/cli/src/bin.ts";
    expect(canonicalModulePaths(code).outside).toEqual(["../elsewhere/src/a.ts", "/abs/path/b.ts"]);
  });
});

describe("main", () => {
  it("rejects an unknown argument before building", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(["--force"])).toBe(1);
    expect(error).toHaveBeenCalledWith(
      'promote: unknown argument "--force"; usage: pnpm promote [--check]',
    );
    error.mockRestore();
  });
});
