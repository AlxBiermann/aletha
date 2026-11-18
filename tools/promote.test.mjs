import { describe, expect, it, vi } from "vitest";
import { foreignImports, main } from "./promote.mjs";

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
