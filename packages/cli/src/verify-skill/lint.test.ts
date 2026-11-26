import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadVerifySkill } from "./lint.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURE = join(REPO_ROOT, "fixtures/verify-skill/verify-ok");

function aletha(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

const temps: string[] = [];

/** A temp folder holding a copy of the fixture as `verify-ok/`; removed after the test. */
function copy(): string {
  const parent = mkdtempSync(join(tmpdir(), "aletha-verify-lint-"));
  temps.push(parent);
  cpSync(FIXTURE, join(parent, "verify-ok"), { recursive: true });
  return parent;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("aletha verify lint", () => {
  it("accepts the fixture skill", () => {
    expect(aletha(REPO_ROOT, "verify", "lint", "fixtures/verify-skill/verify-ok/")).toEqual({
      code: 0,
      out: "verify lint ok: verify-ok (1 feature(s), 0 verified)\n",
    });
  });

  it.each([
    ["fixtures/verify-skill/nope", "no such folder"],
    ["fixtures/verify-skill/verify-ok/SKILL.md", "not a folder"],
    ["fixtures/verify-skill", "no SKILL.md, so it is no skill folder"],
  ])("refuses %s with one line", (dir, reason) => {
    expect(aletha(REPO_ROOT, "verify", "lint", dir)).toEqual({
      code: 1,
      out: `verify lint: cannot read ${dir}: ${reason}\n`,
    });
  });

  it("refuses symlinks out of the folder without following them, and protected names", () => {
    const parent = copy();
    const skill = join(parent, "verify-ok");
    mkdirSync(join(parent, "outside"));
    // A valid map outside: followed, it would pair with the driver below and pass.
    cpSync(join(skill, "features/counter.md"), join(parent, "outside/extra.md"));
    symlinkSync("../../outside/extra.md", join(skill, "features/extra.md"));
    symlinkSync("../outside", join(skill, "references"));
    cpSync(join(skill, "drivers/counter.mjs"), join(skill, "drivers/extra.mjs"));
    mkdirSync(join(skill, "scripts"));
    writeFileSync(join(skill, "scripts/helper.mjs"), "export {};\n");
    writeFileSync(join(skill, "package.json"), "{}\n");
    expect(aletha(parent, "verify", "lint", "verify-ok")).toEqual({
      code: 1,
      out: [
        "verify-ok/features/extra.md: symlink to ../../outside/extra.md points out of the skill folder and is not followed; put the file itself here",
        "verify-ok/references: symlink to ../outside points out of the skill folder and is not followed; put the file itself here",
        "verify-ok/package.json: not allowed in a generated skill (a protected name, so its PR would wait for a human); the skill runs with the repo's own dependencies",
        "verify-ok/scripts/: not allowed in a generated skill (a protected name, so its PR would wait for a human); helpers belong in app.mjs or a driver",
        "verify lint: 4 finding(s) in verify-ok",
        "",
      ].join("\n"),
    });
  });

  it("names a module outside app.mjs and drivers/ with its fix, and keeps app.mjs and drivers", () => {
    const parent = copy();
    const skill = join(parent, "verify-ok");
    mkdirSync(join(skill, "lib"));
    writeFileSync(join(skill, "lib/helpers.mjs"), "export const helper = 1;\n");
    writeFileSync(join(skill, "drivers/.shared.mjs"), "export {};\n");
    const rule =
      "a module that is neither app.mjs nor a driver: no run record binds it, so an edit would not make a recorded run stale; move it into app.mjs or a driver";
    expect(aletha(parent, "verify", "lint", "verify-ok")).toEqual({
      code: 1,
      out: [
        `verify-ok/drivers/.shared.mjs: ${rule}`,
        `verify-ok/lib/helpers.mjs: ${rule}`,
        "verify lint: 2 finding(s) in verify-ok",
        "",
      ].join("\n"),
    });
  });

  it("names the skill's real folder when reached through a symlink", () => {
    const parent = copy();
    symlinkSync("verify-ok", join(parent, "linked"));
    expect(aletha(parent, "verify", "lint", "linked")).toEqual({
      code: 0,
      out: "verify lint ok: verify-ok (1 feature(s), 0 verified)\n",
    });
  });

  it("gives the next commands the skill's real root, its features and its records' lint", () => {
    const loaded = loadVerifySkill(FIXTURE);
    expect(loaded.ok && loaded.root).toBe(FIXTURE);
    expect(loaded.ok && loaded.lint.features).toEqual([
      { id: "counter", map: "features/counter.md", driver: "drivers/counter.mjs", status: "draft" },
    ]);
    expect(loaded.ok && loaded.records).toEqual({ verified: [], unrecorded: [], findings: [] });
  });
});
