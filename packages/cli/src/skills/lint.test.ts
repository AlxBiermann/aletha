import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lintSkills, lintSkillsIn, repositoryRoot } from "./lint.ts";

const VALID = "---\nname: alpha\ndescription: Does work. Use when asked.\n---\n\n# Alpha\n";

let temps: string[] = [];
afterEach(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  temps = [];
});

/** A temp repository (no git: its root is itself) with `.agents/skills/alpha`. */
function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-skills-lint-")));
  temps.push(root);
  mkdirSync(join(root, ".agents/skills/alpha"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/alpha/SKILL.md"), VALID);
  return root;
}

describe("lintSkills", () => {
  it("lints the repository's .agents/skills by default", () => {
    const root = repo();
    expect(lintSkills(root, undefined, root)).toEqual({
      code: 0,
      summary: "skills ok: 1 skill(s)",
      findings: [],
    });
  });

  it("passes without a default directory and refuses a missing one named on the command line", () => {
    const root = repo();
    rmSync(join(root, ".agents"), { recursive: true });
    expect(lintSkills(root, undefined, root).summary).toBe(
      "skills ok: no .agents/skills directory",
    );
    expect(lintSkills(root, "skills", root)).toEqual({
      code: 1,
      summary: "skills lint: cannot read skills: no such folder",
      findings: [],
    });
  });

  it("reads a linked skills directory once, with paths where the skills live", () => {
    const root = repo();
    mkdirSync(join(root, ".claude"));
    symlinkSync("../.agents/skills", join(root, ".claude/skills"));
    symlinkSync("alpha", join(root, ".agents/skills/alias"));
    writeFileSync(join(root, ".agents/skills/alpha/SKILL.md"), VALID.replace("Use", "Apply"));
    const finding =
      '.agents/skills/alpha/SKILL.md: `description` must say when to use the skill ("Use when …")';
    for (const dir of [".claude/skills", ".agents/skills"]) {
      expect(lintSkills(root, dir, root)).toEqual({
        code: 1,
        summary: "skills lint: 1 finding(s) in 1 skill(s)",
        findings: [finding],
      });
    }
  });

  it("lints a linked skill folder under its link name when its target is no sibling", () => {
    const root = repo();
    mkdirSync(join(root, "shared/beta"), { recursive: true });
    writeFileSync(join(root, "shared/beta/SKILL.md"), VALID.replace("alpha", "beta"));
    symlinkSync("../../shared/beta", join(root, ".agents/skills/gamma"));
    expect(lintSkills(root, undefined, root).findings).toEqual([
      '.agents/skills/gamma/SKILL.md: `name` "beta" must equal the folder name "gamma"',
    ]);
  });

  it("refuses links out of the repository and links that do not resolve, never reading them", () => {
    const root = repo();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "aletha-skills-outside-")));
    temps.push(outside);
    mkdirSync(join(outside, "beta"));
    writeFileSync(join(outside, "beta/SKILL.md"), "not read\n");
    symlinkSync(join(outside, "beta"), join(root, ".agents/skills/beta"));
    symlinkSync("missing", join(root, ".agents/skills/broken"));
    mkdirSync(join(root, ".agents/skills/delta"));
    symlinkSync(join(outside, "beta/SKILL.md"), join(root, ".agents/skills/delta/SKILL.md"));
    expect(lintSkills(root, undefined, root)).toEqual({
      code: 1,
      summary: "skills lint: 3 finding(s) in 2 skill(s)",
      findings: [
        `.agents/skills/beta: symlink to ${outside}/beta points out of the repository; put the skill itself here`,
        ".agents/skills/broken: symlink to missing does not resolve; fix or remove the link",
        `.agents/skills/delta/SKILL.md: symlink to ${outside}/beta/SKILL.md points out of the repository; put the file itself here`,
      ],
    });
    symlinkSync(outside, join(root, "elsewhere"));
    expect(lintSkills(root, "elsewhere", root)).toEqual({
      code: 1,
      summary:
        "skills lint: elsewhere leads out of the repository; lint the skills where they live",
      findings: [],
    });
  });

  it("refuses a file named as the skills directory, or a path below a file", () => {
    const root = repo();
    expect(lintSkills(root, ".agents/skills/alpha/SKILL.md", root).summary).toBe(
      "skills lint: cannot read .agents/skills/alpha/SKILL.md: not a folder",
    );
    expect(lintSkills(root, ".agents/skills/alpha/SKILL.md/x", root).summary).toBe(
      "skills lint: cannot read .agents/skills/alpha/SKILL.md/x: no such folder",
    );
  });

  it("refuses a default skills directory behind a link that does not resolve instead of passing", () => {
    const root = repo();
    rmSync(join(root, ".agents/skills"), { recursive: true });
    symlinkSync("../gone", join(root, ".agents/skills"));
    expect(lintSkills(root, undefined, root)).toEqual({
      code: 1,
      summary:
        "skills lint: cannot read .agents/skills: symlink .agents/skills to ../gone does not resolve",
      findings: [],
    });
    rmSync(join(root, ".agents"), { recursive: true });
    symlinkSync("gone", join(root, ".agents"));
    expect(lintSkills(root, undefined, root).summary).toBe(
      "skills lint: cannot read .agents/skills: symlink .agents to gone does not resolve",
    );
  });

  it("reports a SKILL.md that is a folder or a link that does not resolve", () => {
    const root = repo();
    mkdirSync(join(root, ".agents/skills/beta/SKILL.md"), { recursive: true });
    mkdirSync(join(root, ".agents/skills/gamma"));
    symlinkSync("NOTES.md", join(root, ".agents/skills/gamma/SKILL.md"));
    expect(lintSkills(root, undefined, root).findings).toEqual([
      ".agents/skills/beta/SKILL.md: not a file; put the skill's text in it",
      ".agents/skills/gamma/SKILL.md: symlink to NOTES.md does not resolve; fix or remove the link",
    ]);
  });
});

describe("repositoryRoot", () => {
  it("is the git work tree around the directory, else the directory itself", () => {
    const root = repo();
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    execFileSync("git", ["init", "-q", root], { env, stdio: "pipe" });
    expect(repositoryRoot(join(root, ".agents/skills"))).toBe(root);
    const plain = repo();
    expect(repositoryRoot(plain)).toBe(plain);
  });
});

describe("lintSkillsIn", () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );

  /** A git repository with valid skills and, in `sub/`, a folder whose skill is misnamed. */
  function nested(): string {
    const root = repo();
    execFileSync("git", ["init", "-q", root], { env, stdio: "pipe" });
    mkdirSync(join(root, "sub/.agents/skills/bad"), { recursive: true });
    writeFileSync(join(root, "sub/.agents/skills/bad/SKILL.md"), VALID);
    return root;
  }

  it("skills lint --root lints the named root's skills, with paths relative to it", () => {
    const root = nested();
    const sub = join(root, "sub");
    const finding = '.agents/skills/bad/SKILL.md: `name` "alpha" must equal the folder name "bad"';
    const red = {
      code: 1,
      summary: "skills lint: 1 finding(s) in 1 skill(s)",
      findings: [finding],
    };
    expect(lintSkillsIn(sub, undefined, ".")).toEqual(red);
    expect(lintSkillsIn(root, undefined, "sub")).toEqual(red);
    expect(lintSkillsIn(sub, ".agents/skills", ".")).toEqual(red);
    expect(lintSkillsIn(root, "sub/.agents/skills", "sub")).toEqual(red);
    expect(lintSkillsIn(sub, "..", ".").summary).toBe(
      "skills lint: .. leads out of the repository; lint the skills where they live",
    );
    expect(lintSkillsIn(root, undefined, "src")).toEqual({
      code: 1,
      summary: "skills lint: cannot read --root src: no such folder",
      findings: [],
    });
    expect(lintSkillsIn(sub, undefined, ".agents")).toEqual({
      code: 0,
      summary: "skills ok: no .agents/skills directory",
      findings: [],
    });
  });

  it("skills lint --root absent: a run in a subdirectory still lints the git root's skills", () => {
    const root = nested();
    expect(lintSkillsIn(join(root, "sub"), undefined, undefined)).toEqual({
      code: 0,
      summary: "skills ok: 1 skill(s)",
      findings: [],
    });
    expect(lintSkillsIn(join(root, "sub"), undefined, undefined)).toEqual(
      lintSkills(root, undefined, root),
    );
  });
});
