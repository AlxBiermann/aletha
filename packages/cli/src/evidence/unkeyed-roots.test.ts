import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
