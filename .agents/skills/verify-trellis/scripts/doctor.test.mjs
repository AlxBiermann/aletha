// `drive.mjs doctor` on scratch layouts: a workspace link must resolve into the repo (#102).
// Run: pnpm exec vitest run --root .agents/skills/verify-trellis/scripts
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, expect, test } from "vitest";
import { makeTempDir } from "./drive.mjs";

const LINK = "packages/cli/node_modules/@trellis/core";
const REPAIR = `rm ${LINK} && pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`;
const scratch = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp dir with `packages/core/` in it, removed after the test. */
function tempTree() {
  const dir = makeTempDir();
  scratch.push(dir);
  mkdirSync(join(dir, "packages/core"), { recursive: true });
  return dir;
}

/** A scratch repo with this `drive.mjs` and `@trellis/core` linked to `target(linkDir)`. */
function layout(target) {
  const root = tempTree();
  const scripts = join(root, ".agents/skills/verify-trellis/scripts");
  mkdirSync(scripts, { recursive: true });
  copyFileSync(join(import.meta.dirname, "drive.mjs"), join(scripts, "drive.mjs"));
  const linkDir = join(root, "packages/cli/node_modules/@trellis");
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(target(linkDir), join(root, LINK));
  return root;
}

/** Runs the scratch repo's `drive.mjs doctor`; returns `{ code, out }` with stderr appended. */
function doctor(root) {
  const script = join(root, ".agents/skills/verify-trellis/scripts/drive.mjs");
  const result = spawnSync(process.execPath, [script, "doctor"], { cwd: root, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

test("P3: doctor rejects a workspace link that resolves outside the repo and prints the repair", () => {
  const elsewhere = tempTree();
  const { code, out } = doctor(layout(() => join(elsewhere, "packages/core")));
  expect(code).toBe(1);
  expect(out).toContain(`workspace link ${LINK} -> ${join(elsewhere, "packages/core")}`);
  expect(out).toContain("outside this repo");
  expect(out).toContain(REPAIR);
  expect(out).not.toContain("run `pnpm install`");
});

test("P3: doctor rejects a workspace link into a deleted copy and prints the repair", () => {
  const copy = tempTree();
  const root = layout((linkDir) => relative(linkDir, join(copy, "packages/core")));
  rmSync(copy, { recursive: true, force: true });
  const { code, out } = doctor(root);
  expect(code).toBe(1);
  expect(out).toContain("its target does not exist");
  expect(out).toContain(REPAIR);
});

test("P3: doctor reports no link problem when the link resolves into the repo", () => {
  const { code, out } = doctor(layout(() => "../../../core"));
  expect(out).toContain("fixture missing"); // doctor ran its checks
  expect(code).toBe(1);
  expect(out).not.toContain("workspace link");
  expect(out).not.toContain("repair from the repo root");
});
