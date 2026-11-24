// The verdicts of `dead-code` on small in-memory trees: `findDeadCode` with the repository's
// TypeScript parser, so each case runs the check's whole path from source text to finding.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DATA_FILE, findDeadCode } from "./dead-code.mjs";

const entry = (glob, kind) => ({ glob, kind, reason: "test" });

const DATA = {
  analysed: ["packages/**", "tools/**"],
  skipped: [{ glob: "tools/vendor/**", reason: "test" }],
  entries: [
    entry("packages/*/src/index.ts", "public"),
    entry("packages/cli/src/bin.ts", "script"),
    entry("tools/run.mjs", "script"),
    entry("packages/**/*.test.ts", "test"),
    entry("tools/**/*.test.mjs", "test"),
    entry("tools/helper.mjs", "support"),
    entry(".agents/skills/*/scripts/*.mjs", "importer"),
  ],
};

/** A tree in which every rule has a file to match, and nothing is dead. */
const BASE = {
  "packages/core/package.json": JSON.stringify({
    name: "@x/core",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/core/src/index.ts": 'export * from "./policy.ts";\n',
  "packages/core/src/policy.ts": "export const policy = 1;\nexport type Policy = number;\n",
  "packages/cli/src/bin.ts": 'import { policy } from "@x/core";\nconsole.log(policy);\n',
  "tools/run.mjs": "console.log(1);\n",
  "packages/core/src/policy.test.ts":
    'import { policy } from "./policy.ts";\nconsole.log(policy);\n',
  "tools/helper.mjs": "export const help = 1;\n",
  "tools/a.test.mjs": 'import { help } from "./helper.mjs";\nconsole.log(help);\n',
  "tools/vendor/bundle.mjs": "export const neverImported = 1;\n",
  ".agents/skills/s/scripts/x.mjs": "console.log(1);\n",
  "README.md": "# x\n",
};

/** The findings of `BASE` with `files` added (a `null` text removes a file). */
function findings(files = {}, data = DATA) {
  const tree = { ...BASE, ...files };
  const paths = Object.keys(tree).filter((path) => tree[path] !== null);
  return findDeadCode({ ts, paths, readText: (path) => tree[path], data });
}

describe("dead-code: files", () => {
  it("passes a tree whose every file an entry reaches and whose every export is read", () => {
    expect(findings()).toEqual([]);
  });

  it("rejects a file no entry point reaches, in tools/ and in packages/", () => {
    const tree = {
      "tools/lib/orphan.mjs": "export const a = 1;\n",
      "packages/core/src/orphan.ts": "export const b = 1;\n",
    };
    expect(findings(tree)).toEqual([
      "packages/core/src/orphan.ts: unused file, no entry point reaches it: delete it, or import it",
      "tools/lib/orphan.mjs: unused file, no entry point reaches it: delete it, or import it",
    ]);
  });

  it("rejects a production file only tests reach, and passes a test helper the data names", () => {
    const tree = {
      "tools/lib/only-tests.mjs": "export const a = 1;\n",
      "tools/b.test.mjs": 'import { a } from "./lib/only-tests.mjs";\nconsole.log(a);\n',
    };
    expect(findings(tree)).toEqual([
      "tools/lib/only-tests.mjs: only tests reach this file: delete it with its tests, or use it",
    ]);
  });

  it("follows imports of importers outside the analysed globs, never judging them", () => {
    const tree = {
      ".agents/skills/s/scripts/x.mjs": 'import { q } from "../../../../tools/lib/q.mjs";\nq();\n',
      "tools/lib/q.mjs": "export function q() {}\n",
    };
    expect(findings(tree)).toEqual([]);
    expect(
      findings({ ...tree, ".agents/skills/s/scripts/x.mjs": "export const dead = 1;\n" }),
    ).toEqual(["tools/lib/q.mjs: unused file, no entry point reaches it: delete it, or import it"]);
  });
});

describe("dead-code: exports", () => {
  it("rejects an unused value export in tools/ and type-only exports in packages/", () => {
    const tree = {
      "tools/run.mjs": "export const unusedProbe = 1;\n",
      "packages/cli/src/bin.ts": 'import "./gate.ts";\n',
      "packages/cli/src/gate.ts": "export type UnusedProbe = string;\nexport interface Unused {}\n",
    };
    expect(findings(tree)).toEqual([
      "packages/cli/src/gate.ts:1: export UnusedProbe is unused: delete it, or use it",
      "packages/cli/src/gate.ts:2: export Unused is unused: delete it, or use it",
      "tools/run.mjs:1: export unusedProbe is unused: delete it, or use it",
    ]);
  });

  it("rejects an export only tests import, and keeps one its own module uses", () => {
    const tree = {
      "tools/run.mjs": 'import { main } from "./lib/z.mjs";\nmain();\n',
      "tools/lib/z.mjs":
        "export function helper() {}\nexport function main() {\n  return helper();\n}\nexport function testOnly() {}\n",
      "tools/lib/z.test.mjs":
        'import { helper, testOnly } from "./z.mjs";\nhelper();\ntestOnly();\n',
    };
    expect(findings(tree)).toEqual([
      "tools/lib/z.mjs:5: export testOnly is used only by tests: delete it with its tests, or use it",
    ]);
  });

  it("follows a re-export through a module index to the module, and judges the index's own", () => {
    const tree = {
      "packages/cli/src/bin.ts": 'import { runGate } from "./gate/index.ts";\nrunGate({});\n',
      "packages/cli/src/gate/index.ts":
        'export { runGate } from "./run.ts";\nexport type { Opts } from "./run.ts";\n',
      "packages/cli/src/gate/run.ts":
        "export interface Opts {}\nexport function runGate(options: Opts) {\n  return options;\n}\nexport const unread = 1;\n",
    };
    expect(findings(tree)).toEqual([
      "packages/cli/src/gate/index.ts:2: export Opts is unused: delete it, or use it",
      "packages/cli/src/gate/run.ts:5: export unread is unused: delete it, or use it",
    ]);
  });

  it("passes a use on through export *, and does not judge what a package entry re-exports", () => {
    const tree = {
      "tools/run.mjs": 'import { a } from "./lib/all.mjs";\na();\n',
      "tools/lib/all.mjs": 'export * from "./parts.mjs";\n',
      "tools/lib/parts.mjs": "export function a() {}\nexport function b() {}\n",
    };
    expect(findings(tree)).toEqual([
      "tools/lib/parts.mjs:2: export b is unused: delete it, or use it",
    ]);
  });

  it("reads ns.x of a namespace import as a use of x, any other use of ns as a use of all", () => {
    const parts = "export function a() {}\nexport function b() {}\n";
    const member = {
      "tools/run.mjs": 'import * as ns from "./lib/n.mjs";\nns.a();\n',
      "tools/lib/n.mjs": parts,
    };
    expect(findings(member)).toEqual([
      "tools/lib/n.mjs:2: export b is unused: delete it, or use it",
    ]);
    const whole = {
      ...member,
      "tools/run.mjs": 'import * as ns from "./lib/n.mjs";\nconsole.log(ns);\n',
    };
    expect(findings(whole)).toEqual([]);
  });

  it("reads import(), require() and import types as uses", () => {
    const tree = {
      "tools/run.mjs": 'await import("./lib/d.mjs");\nrequire("./lib/r.mjs");\n',
      "tools/lib/d.mjs": "export const d = 1;\n",
      "tools/lib/r.mjs": "export const r = 1;\n",
      "packages/cli/src/bin.ts": 'let x: import("./t.ts").T | undefined;\nconsole.log(x);\n',
      "packages/cli/src/t.ts": "export type T = string;\nexport type U = number;\n",
    };
    expect(findings(tree)).toEqual([
      "packages/cli/src/t.ts:2: export U is unused: delete it, or use it",
    ]);
  });

  it("counts no use inside the export's own declaration, and none in a comment", () => {
    const tree = {
      "tools/run.mjs": 'import "./lib/self.mjs";\n',
      "tools/lib/self.mjs":
        'export function dead(n) {\n  return n > 0 ? dead(n - 1) : 0;\n}\n/** @see dead2 {@link dead2} */\nexport const dead2 = 1;\n/** @typedef {import("./kept.mjs").K} K */\n',
      "tools/lib/kept.mjs": "export class K {}\n",
      "packages/cli/src/bin.ts": 'import "./tree.ts";\n',
      "packages/cli/src/tree.ts":
        "export interface DeadTree {\n  kids: DeadTree[];\n}\n/** @type {typeof x} */\nexport const x = 1;\n",
    };
    expect(findings(tree)).toEqual([
      "packages/cli/src/tree.ts:1: export DeadTree is unused: delete it, or use it",
      "packages/cli/src/tree.ts:5: export x is unused: delete it, or use it",
      "tools/lib/kept.mjs: unused file, no entry point reaches it: delete it, or import it",
      "tools/lib/self.mjs:1: export dead is unused: delete it, or use it",
      "tools/lib/self.mjs:5: export dead2 is unused: delete it, or use it",
    ]);
  });

  it("follows uses from declaration to declaration, from the module's top-level code", () => {
    const tree = { "tools/run.mjs": "export const a = 1,\n  b = a;\nconsole.log(b);\n" };
    expect(findings(tree)).toEqual([]);
    expect(findings({ "tools/run.mjs": "export const a = 1,\n  b = a;\n" })).toEqual([
      "tools/run.mjs:1: export a is unused: delete it, or use it",
      "tools/run.mjs:2: export b is unused: delete it, or use it",
    ]);
  });

  it("rejects exports that only a cycle of dead code uses, within a module and across modules", () => {
    const tree = {
      "tools/run.mjs": 'import "./lib/cycle.mjs";\nimport "./lib/other.mjs";\n',
      "tools/lib/cycle.mjs":
        'import { deadD } from "./other.mjs";\nexport function deadA() {\n  return keepA;\n}\nfunction keepA() {\n  return deadA;\n}\nexport const deadB = () => deadC;\nexport const deadC = () => deadB;\nexport const deadE = () => deadD;\n',
      "tools/lib/other.mjs":
        'import { deadE } from "./cycle.mjs";\nexport const deadD = () => deadE;\n',
    };
    expect(findings(tree)).toEqual([
      "tools/lib/cycle.mjs:2: export deadA is unused: delete it, or use it",
      "tools/lib/cycle.mjs:8: export deadB is unused: delete it, or use it",
      "tools/lib/cycle.mjs:9: export deadC is unused: delete it, or use it",
      "tools/lib/cycle.mjs:10: export deadE is unused: delete it, or use it",
      "tools/lib/other.mjs:2: export deadD is unused: delete it, or use it",
    ]);
  });

  it("rejects a CommonJS module, which it cannot judge: by extension or by module.exports", () => {
    const tree = {
      "tools/run.mjs": 'require("./lib/c.cjs");\nrequire("./lib/m.js");\n',
      "tools/lib/c.cjs": 'exports["deadE"] = 2;\n',
      "tools/lib/m.js": "Object.assign(module.exports, { a: 1 });\n",
    };
    expect(findings(tree)).toEqual([
      "tools/lib/c.cjs: is CommonJS (.cjs, .cts or module.exports), which dead-code cannot judge: write it as an ES module",
      "tools/lib/m.js: is CommonJS (.cjs, .cts or module.exports), which dead-code cannot judge: write it as an ES module",
    ]);
  });

  it("never judges a skipped file", () => {
    expect(findings({ "tools/vendor/other.mjs": "export const x = 1;\n" })).toEqual([]);
  });
});

describe("dead-code: entry data", () => {
  it("rejects an analysed, entry or skipped glob that matches no file", () => {
    const data = {
      ...DATA,
      analysed: [...DATA.analysed, "lib/**"],
      skipped: [...DATA.skipped, { glob: "tools/gone/**", reason: "test" }],
      entries: [...DATA.entries, entry("tools/gone.mjs", "script")],
    };
    expect(findings({}, data)).toEqual([
      `${DATA_FILE}: lib/** matches no file: remove it`,
      `${DATA_FILE}: tools/gone/** matches no file: remove it`,
      `${DATA_FILE}: tools/gone.mjs matches no file: remove it`,
    ]);
  });

  it("rejects an importer entry that matches an analysed file", () => {
    const data = { ...DATA, entries: [...DATA.entries, entry("tools/lib/*.mjs", "importer")] };
    expect(findings({ "tools/lib/q.mjs": "export const q = 1;\n" }, data)).toEqual([
      `${DATA_FILE}: importer tools/lib/q.mjs is analysed: importers live outside it`,
      "tools/lib/q.mjs:1: export q is unused: delete it, or use it",
    ]);
  });
});
