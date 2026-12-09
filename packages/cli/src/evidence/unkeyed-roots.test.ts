import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBundle } from "./bundle.ts";
import { branchChangeKey } from "./change-key.ts";
import { sourceHash } from "./repo.ts";

// The product's change key and `sourceHash` leave out `.delos/receipts/` as they leave out
// `.aletha/evidence/` (#869): a Delos receipt is committed after the run it records. Only the
// product: Stage 0 follows in #871, so these cases stay out of the parity test `change-key.test.ts`.

let root = "";

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "probe");
    vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
  }
  root = mkdtempSync(join(tmpdir(), "aletha-unkeyed-"));
  git("init", "-q", "-b", "main");
  write("src/a.ts", "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", "agent/1-x");
  write("src/a.ts", "export const a = 2;\n");
  git("commit", "-qam", "change");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]): void {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const keys = () => ({ change: branchChangeKey(root), source: sourceHash(root) });

describe("unkeyed roots", () => {
  it("leaves out .delos/receipts/ when a receipt is written and committed", () => {
    const before = keys();
    write(".delos/receipts/1.json", "{}\n");
    write(".delos/receipts/1.bundle.json", '{"bundle":1}\n');
    expect(keys()).toEqual(before);
    git("add", "-A");
    expect(keys()).toEqual(before);
    git("commit", "-qm", "receipt");
    expect(keys()).toEqual(before);
  });

  it.each([".delos/receipts-old/1.json", ".delos/keys/local/a.pub"])(
    "leaves out .delos/receipts/ only: %s changes both keys",
    (path) => {
      const before = keys();
      write(path, "k\n");
      const after = keys();
      expect(after.change).not.toBe(before.change);
      expect(after.source).not.toBe(before.source);
    },
  );
});

describe("stray entries under .delos/receipts/", () => {
  const HOLDS =
    ".delos/receipts/ holds only the Delos receipts <N>.json and <N>.bundle.json, each a regular file";

  /** The message `readBundle` refuses the tree with, or "" when it reads. */
  function refusal(): string {
    try {
      readBundle(root, 1);
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  it("stray: accepts the receipt pairs Delos writes", () => {
    write(".delos/receipts/1.json", "{}\n");
    write(".delos/receipts/1.bundle.json", "{}\n");
    write(".delos/receipts/27.json", "{}\n");
    expect(refusal()).toBe("");
    expect(readBundle(root, 1)).toBeNull();
  });

  it("stray: refuses a file, a dotfile, a directory with a receipt name and a symlink by name", () => {
    write(".delos/receipts/1.json", "{}\n");
    write(".delos/receipts/evil.mjs", "export default 1;\n");
    write(".delos/receipts/.DS_Store", "");
    write(".delos/receipts/2.json/x", "{}\n");
    symlinkSync("../../src/a.ts", join(root, ".delos/receipts/3.bundle.json"));
    expect(refusal()).toBe(
      [
        "the evidence bundle is invalid:",
        `  .delos/receipts/.DS_Store: unexpected file; ${HOLDS}. Fix: remove it: rm .delos/receipts/.DS_Store`,
        `  .delos/receipts/2.json: unexpected directory; ${HOLDS}. Fix: remove it: rm -r .delos/receipts/2.json`,
        `  .delos/receipts/3.bundle.json: unexpected entry; ${HOLDS}. Fix: remove it: rm .delos/receipts/3.bundle.json`,
        `  .delos/receipts/evil.mjs: unexpected file; ${HOLDS}. Fix: remove it: rm .delos/receipts/evil.mjs`,
        "fix or remove the named entries, then capture again",
      ].join("\n"),
    );
  });

  it("stray: refuses .delos/receipts as a symlink to a directory", () => {
    write("elsewhere/1.json", "{}\n");
    mkdirSync(join(root, ".delos"));
    symlinkSync("../elsewhere", join(root, ".delos/receipts"));
    expect(refusal()).toContain(
      `  .delos/receipts: no directory; ${HOLDS}. Fix: remove it: rm .delos/receipts\n`,
    );
  });
});
