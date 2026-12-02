import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { typecheckResult } from "./typecheck.mjs";

const SCRIPT = join(import.meta.dirname, "typecheck.mjs");
const temps = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A judged tree with `packages/<name>/tsconfig.json` for each of `packages`. */
function tree(packages) {
  const root = mkdtempSync(join(tmpdir(), "aletha-typecheck-"));
  temps.push(root);
  for (const name of packages) {
    mkdirSync(join(root, "packages", name), { recursive: true });
    writeFileSync(join(root, "packages", name, "tsconfig.json"), "{}\n");
  }
  return root;
}

/** A `tsc` that fails for a config whose path contains `bad`, saying which, and passes otherwise. */
function fakeTsc(root) {
  const bin = join(root, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const script =
    '#!/bin/sh\n[ "$1 $2" = "--noEmit -p" ] || exit 9\ncase "$3" in *bad*) echo "TS2322 in $3"; echo "on stderr" >&2; exit 2;; esac\n';
  writeFileSync(join(bin, "tsc"), script);
  chmodSync(join(bin, "tsc"), 0o755);
}

/** The row's command, `node <judge>/tools/gate/checks/typecheck.mjs …args`. */
const typecheck = (...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: process.env });

describe("typecheckResult", () => {
  it("is green and says why without a packages/*/tsconfig.json", () => {
    expect(typecheckResult([])).toEqual({ green: true, output: "no packages/*/tsconfig.json" });
  });

  it("is green without output when every config is green", () => {
    const runs = [{ config: "packages/a/tsconfig.json", green: true, output: "" }];
    expect(typecheckResult(runs)).toEqual({ green: true, output: "" });
  });

  it("is red with each red config's output after its path, in order", () => {
    const runs = [
      { config: "packages/a/tsconfig.json", green: false, output: "one\n" },
      { config: "packages/b/tsconfig.json", green: true, output: "" },
      { config: "packages/c/tsconfig.json", green: false, output: "two" },
    ];
    expect(typecheckResult(runs)).toEqual({
      green: false,
      output: "packages/a/tsconfig.json:\none\n\npackages/c/tsconfig.json:\ntwo",
    });
  });
});

describe("node tools/gate/checks/typecheck.mjs --root <dir>", () => {
  it("runs the judged tree's tsc once per package config and prints only the red ones", () => {
    const root = tree(["a", "bad", "c"]);
    mkdirSync(join(root, "packages", "no-config"));
    writeFileSync(join(root, "packages", "file"), "");
    fakeTsc(root);
    expect(typecheck("--root", root)).toMatchObject({
      status: 1,
      stdout: "packages/bad/tsconfig.json:\nTS2322 in packages/bad/tsconfig.json\non stderr\n\n",
      stderr: "",
    });
  });

  it("exits 0 and prints nothing when every config is green", () => {
    const root = tree(["a", "c"]);
    fakeTsc(root);
    expect(typecheck("--root", root)).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("exits 0 and says why on a tree without package configs", () => {
    const root = tree([]);
    expect(typecheck("--root", root)).toMatchObject({
      status: 0,
      stdout: "no packages/*/tsconfig.json\n",
      stderr: "",
    });
  });

  it("is red when the judged tree has no tsc, and names it", () => {
    const root = tree(["a"]);
    expect(typecheck("--root", root)).toMatchObject({
      status: 1,
      stdout: `packages/a/tsconfig.json:\n${root}/node_modules/.bin/tsc not found; run \`pnpm install\` in ${root}\n`,
    });
  });

  it("refuses other arguments with its usage, exit 2", () => {
    const usage = "usage: node tools/gate/checks/typecheck.mjs --root <dir>";
    for (const args of [[], ["--root"], ["--root", ""], ["--root", ".", "--fix"], ["."]]) {
      expect(typecheck(...args), args.join(" ")).toMatchObject({
        status: 2,
        stdout: "",
        stderr: `${usage}\n`,
      });
    }
    const root = tree([]);
    const missing = join(root, "missing");
    expect(typecheck("--root", missing)).toMatchObject({
      status: 2,
      stderr: `--root ${missing}: ${missing} is not a directory; ${usage}\n`,
    });
  });
});
