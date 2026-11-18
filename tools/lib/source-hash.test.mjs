import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./sh.mjs";
import { sourceHash } from "./source-hash.mjs";

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRepo() {
  const root = mkdtempSync(join(tmpdir(), "trellis-hash-"));
  tempDirs.push(root);
  expect(run("git", ["init", "-q"], { cwd: root }).code).toBe(0);
  writeFileSync(join(root, ".gitignore"), "ignored/\n");
  writeFileSync(join(root, "a.txt"), "a\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/b.txt"), "b\n");
  return root;
}

describe("sourceHash", () => {
  it("is a stable sha256 over tracked and untracked files", () => {
    const root = tempRepo();
    const first = sourceHash(root);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceHash(root)).toBe(first);
    expect(run("git", ["add", "-A"], { cwd: root }).code).toBe(0);
    expect(sourceHash(root)).toBe(first);
  });

  it("changes when a source file changes", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    writeFileSync(join(root, "src/b.txt"), "changed\n");
    expect(sourceHash(root)).not.toBe(before);
  });

  it("ignores evidence, ignored files, and deleted tracked files", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    mkdirSync(join(root, ".trellis/evidence/7"), { recursive: true });
    writeFileSync(join(root, ".trellis/evidence/7/P1.txt"), "transcript\n");
    mkdirSync(join(root, "ignored"));
    writeFileSync(join(root, "ignored/x.txt"), "x\n");
    expect(sourceHash(root)).toBe(before);

    writeFileSync(join(root, "gone.txt"), "soon gone\n");
    expect(run("git", ["add", "gone.txt"], { cwd: root }).code).toBe(0);
    rmSync(join(root, "gone.txt"));
    expect(sourceHash(root)).toBe(before);
  });

  it("hashes a symlink by its target", () => {
    const root = tempRepo();
    symlinkSync("src", join(root, "link"));
    const withLink = sourceHash(root);
    rmSync(join(root, "link"));
    symlinkSync("a.txt", join(root, "link"));
    expect(sourceHash(root)).not.toBe(withLink);
  });

  // Root ignores directory permissions, so git would not warn there.
  it.skipIf(process.getuid?.() === 0)("is the same when git warns on stderr", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    const xdg = mkdtempSync(join(tmpdir(), "trellis-xdg-"));
    tempDirs.push(xdg);
    const saved = process.env.XDG_CONFIG_HOME;
    try {
      mkdirSync(join(xdg, "git"), { mode: 0o000 });
      process.env.XDG_CONFIG_HOME = xdg;
      const probe = run("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root });
      expect(probe.stderr).toMatch(/^warning: unable to access/);
      expect(sourceHash(root)).toBe(before);
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
      chmodSync(join(xdg, "git"), 0o755);
    }
  });
});
