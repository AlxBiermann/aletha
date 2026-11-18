// `drive.mjs doctor` on scratch layouts: a workspace link must resolve into the repo (#102).
// Run: pnpm exec vitest run --root .agents/skills/verify-trellis/scripts
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, expect, test } from "vitest";
import { makeTempDir, workspaceLinkProblems } from "./drive.mjs";

const LINK = "packages/cli/node_modules/@trellis/core";
const REPAIR = `rm ${LINK} && pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`;
const scratch = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp dir holding the workspace package `packages/core` (`@trellis/core`), removed after. */
function tempTree() {
  const dir = makeTempDir();
  scratch.push(dir);
  mkdirSync(join(dir, "packages/core"), { recursive: true });
  writeFileSync(join(dir, "packages/core/package.json"), '{ "name": "@trellis/core" }\n');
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

/** A layout whose link points into a copy that has since been deleted, as #56 and #10 left it. */
function deletedCopyLayout() {
  const copy = tempTree();
  const root = layout((linkDir) => relative(linkDir, join(copy, "packages/core")));
  rmSync(copy, { recursive: true, force: true });
  return root;
}

test("P3: a workspace link that resolves outside the repo is a problem with its repair", () => {
  const elsewhere = tempTree();
  const problems = workspaceLinkProblems(layout(() => join(elsewhere, "packages/core")));
  expect(problems).toEqual([
    expect.stringContaining(`workspace link ${LINK} -> ${join(elsewhere, "packages/core")}`),
    `repair from the repo root: ${REPAIR}`,
  ]);
  expect(problems[0]).toContain("outside this repo");
});

test("P3: a workspace link into a deleted copy is a problem with its repair", () => {
  const problems = workspaceLinkProblems(deletedCopyLayout());
  expect(problems).toEqual([
    expect.stringContaining("its target does not exist"),
    `repair from the repo root: ${REPAIR}`,
  ]);
});

test("P3: a workspace link that resolves into the repo is no problem", () => {
  expect(workspaceLinkProblems(layout(() => "../../../core"))).toEqual([]);
});

test("P3: a file in packages/ or in place of a package's node_modules is no problem", () => {
  const root = layout(() => "../../../core");
  writeFileSync(join(root, "packages/.DS_Store"), "");
  mkdirSync(join(root, "packages/docs"));
  writeFileSync(join(root, "packages/docs/node_modules"), "");
  expect(workspaceLinkProblems(root)).toEqual([]);
});

test("P3: doctor exits 1 on a link into a deleted copy and prints the repair, not `pnpm install`", () => {
  const root = deletedCopyLayout();
  const script = join(root, ".agents/skills/verify-trellis/scripts/drive.mjs");
  const result = spawnSync(process.execPath, [script, "doctor"], { cwd: root, encoding: "utf8" });
  const out = result.stdout + result.stderr;
  expect(result.status).toBe(1);
  expect(out).toContain(`✖ repair from the repo root: ${REPAIR}`);
  expect(out).not.toContain("run `pnpm install`");
});
