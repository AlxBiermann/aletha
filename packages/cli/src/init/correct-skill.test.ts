import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInstalled } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const SKILL = ".agents/skills/correct";
const FILES = ["SKILL.md", "references/proposals.md", "references/triage.md"];
const MANIFEST = ".aletha/installed.json";
const TEMPLATE = join(import.meta.dirname, "../verify-skill/template/correct");
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-correct-skill-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:GIT_|ALETHA_)/.test(key)),
  ),
  ALETHA_HOME: join(SCRATCH, "aletha-home"),
  HOME: join(SCRATCH, "home"),
};

function repo(): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  writeFileSync(join(dir, "package.json"), '{"name":"app"}');
  return dir;
}

function aletha(dir: string, ...args: string[]): string {
  const { status, output } = runCli(args, { cwd: dir, env: ENV });
  expect(status, output).toBe(0);
  return output;
}
const init = (dir: string) => aletha(dir, "init", "--repo", "acme/x", "--harness", "claude");
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

/** Every file of the skill below `root` is the template's, byte for byte. */
function expectTemplate(root: string): void {
  const found = readdirSync(join(root, SKILL), { recursive: true, withFileTypes: true });
  expect(found.filter((entry) => entry.isFile())).toHaveLength(FILES.length);
  for (const file of FILES) {
    expect(read(root, `${SKILL}/${file}`)).toBe(readFileSync(join(TEMPLATE, file), "utf8"));
  }
}

/** The repository as 0.1.0 left it: without the skill, in the tree and in the manifest. */
function withoutSkill(dir: string): void {
  rmSync(join(dir, SKILL), { recursive: true });
  const manifest = JSON.parse(read(dir, MANIFEST)) as { files: object };
  for (const file of FILES) Reflect.deleteProperty(manifest.files, `${SKILL}/${file}`);
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
}

describe("the correct skill in a repository", () => {
  it("init installs the correct skill, records each file's hash and names it in AGENTS.md", () => {
    const dir = repo();
    expect(init(dir)).toContain(`created: ${SKILL}\n`);
    expectTemplate(dir);
    const { files } = readInstalled(read(dir, MANIFEST));
    for (const file of FILES) {
      const hash = `sha256:${createHash("sha256")
        .update(read(dir, `${SKILL}/${file}`))
        .digest("hex")}`;
      expect(files[`${SKILL}/${file}`]).toEqual({ written: hash, rendered: hash });
    }
    expect(read(dir, "AGENTS.md")).toContain("The `correct` skill");
  });

  it("update installs the correct skill where it is missing and keeps a changed copy", () => {
    const dir = repo();
    init(dir);
    withoutSkill(dir);
    const out = aletha(dir, "update");
    for (const file of FILES) expect(out).toContain(`created: ${SKILL}/${file}\n`);
    expectTemplate(dir);
    appendFileSync(join(dir, SKILL, "SKILL.md"), "ours\n");
    expect(aletha(dir, "update")).toContain(`changed locally: ${SKILL}/SKILL.md\n`);
    expect(read(dir, `${SKILL}/SKILL.md`)).toMatch(/ours\n$/);
  });

  it("neither installs the correct skill over a skill of the repository's own with that name", () => {
    const dir = repo();
    mkdirSync(join(dir, SKILL), { recursive: true });
    writeFileSync(join(dir, SKILL, "SKILL.md"), "ours\n");
    expect(init(dir)).toContain(`kept: ${SKILL}\n`);
    expect(aletha(dir, "update")).not.toContain(SKILL);
    expect(readdirSync(join(dir, SKILL))).toEqual(["SKILL.md"]);
    expect(read(dir, `${SKILL}/SKILL.md`)).toBe("ours\n");
  });

  it("init --local installs the correct skill into the local folder and not the work tree", () => {
    const dir = repo();
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
    const identity = ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid"];
    spawnSync("git", [...identity, "commit", "-q", "--allow-empty", "-m", "base"], {
      cwd: dir,
      env: ENV,
    });
    aletha(dir, "init", "--local", "--base", "refs/heads/main");
    expectTemplate(aletha(dir, "local", "path").trim());
    expect(existsSync(join(dir, ".agents"))).toBe(false);
  });
});
