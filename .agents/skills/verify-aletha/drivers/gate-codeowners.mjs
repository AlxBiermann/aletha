// Driver of features/gate-codeowners.md: `aletha gate codeowners`. Contract: ../SKILL.md.
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectRun, git, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["codeowners/policy.json", "codeowners/CODEOWNERS"];

const UNOWNED =
  ": a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths\n";

/**
 * What `--check` asks of the tree around a current file: a git work tree, no case variant of a
 * protected name inside `agentPaths`, and a regular file to check.
 */
function driveTree(dir) {
  const check = ["gate", "codeowners", "--check"];
  expectRun({
    label: "--check outside a git work tree cannot list the files and refuses",
    args: [...check, "CODEOWNERS"],
    cwd: dir,
    exit: 1,
    includes: [
      "codeowners: cannot list the tree's files (fatal: not a git repository",
      "); run it in the repository\n",
    ],
  });
  git(["init", "-q"], dir);
  expectRun({
    label: "--check without --policy reads .aletha/policy.json and accepts the rendering",
    args: [...check, "CODEOWNERS"],
    cwd: dir,
    exit: 0,
    includes: ["codeowners ok: CODEOWNERS\n"],
  });
  mkdirSync(join(dir, "packages/x/Scripts"), { recursive: true });
  mkdirSync(join(dir, "Tools"));
  for (const file of ["packages/x/Scripts/a.mjs", "packages/x/TSCONFIG.json", "Tools/x.mjs"]) {
    writeFileSync(join(dir, file), "x\n");
  }
  expectRun({
    label: "--check refuses a case variant of a protected name inside agentPaths, not Tools/",
    args: [...check, "CODEOWNERS"],
    cwd: dir,
    exit: 1,
    includes: [
      `packages/x/Scripts/a.mjs ← **/scripts/**${UNOWNED}packages/x/TSCONFIG.json ← **/tsconfig*.json${UNOWNED}`,
    ],
  });
  rmSync(join(dir, "packages"), { recursive: true });
  symlinkSync("CODEOWNERS", join(dir, "link"));
  expectRun({
    label: "--check refuses a symlink to the current file",
    args: [...check, "link"],
    cwd: dir,
    exit: 1,
    includes: ["codeowners: link must be a regular file, not a symlink or directory\n"],
  });
  expectRun({
    label: "--check refuses a directory too",
    args: [...check, "Tools"],
    cwd: dir,
    exit: 1,
    includes: ["codeowners: Tools must be a regular file, not a symlink or directory\n"],
  });
  expectRun({
    label: "--check accepts the tree again once the variants are gone",
    args: [...check, "CODEOWNERS"],
    cwd: dir,
    exit: 0,
    includes: ["codeowners ok: CODEOWNERS\n"],
  });
}

export default function drive() {
  withFixtures(["codeowners"], (dir) => {
    const expected = readFileSync(join(dir, "CODEOWNERS"), "utf8");
    expectRun({
      label: "prints the CODEOWNERS file the policy implies",
      args: ["gate", "codeowners", "--policy", "policy.json"],
      cwd: dir,
      exit: 0,
      includes: [expected],
    });
    mkdirSync(join(dir, ".aletha"));
    cpSync(join(dir, "policy.json"), join(dir, ".aletha/policy.json"));
    driveTree(dir);
    writeFileSync(join(dir, "stale"), `${expected}/docs/ @someone\n`);
    expectRun({
      label: "--check names the first line of a stale file",
      args: ["gate", "codeowners", "--policy", "policy.json", "--check", "stale"],
      cwd: dir,
      exit: 1,
      includes: [
        `codeowners: stale differs from the rendering of policy.json at line ${expected.split("\n").length}\n`,
        '  found:    "/docs/ @someone"\n',
        "  fix: aletha gate codeowners --policy policy.json > stale\n",
      ],
    });
    writeFileSync(join(dir, "unowned"), expected.replace("/tools/** @example-owner", "/tools/**"));
    expectRun({
      label: "--check rejects a protected line whose owner was removed",
      args: ["gate", "codeowners", "--policy", "policy.json", "--check", "unowned"],
      cwd: dir,
      exit: 1,
      includes: ['  expected: "/tools/** @example-owner"\n', '  found:    "/tools/**"\n'],
    });
    const policy = JSON.parse(readFileSync(join(dir, "policy.json"), "utf8"));
    const { codeOwner, agentPaths, ...withoutModel } = policy;
    writeFileSync(join(dir, "no-model.json"), JSON.stringify(withoutModel));
    expectRun({
      label: "a policy without codeOwner and agentPaths cannot be rendered",
      args: ["gate", "codeowners", "--policy", "no-model.json"],
      cwd: dir,
      exit: 1,
      includes: ["  (root): codeOwner and agentPaths are required to render CODEOWNERS\n"],
    });
    writeFileSync(join(dir, "owner-only.json"), JSON.stringify({ ...withoutModel, codeOwner }));
    expectRun({
      label: "codeOwner without agentPaths is an invalid policy",
      args: ["gate", "codeowners", "--policy", "owner-only.json"],
      cwd: dir,
      exit: 1,
      includes: ["policy invalid: owner-only.json\n", "  agentPaths: required with codeOwner\n"],
    });
    const spaced = { ...policy, agentPaths: [...agentPaths, "docs/a b.md"] };
    writeFileSync(join(dir, "space.json"), JSON.stringify(spaced));
    expectRun({
      label: "a pattern CODEOWNERS cannot express is refused with its index",
      args: ["gate", "codeowners", "--policy", "space.json"],
      cwd: dir,
      exit: 1,
      includes: [`  agentPaths.${agentPaths.length}: CODEOWNERS cannot express whitespace`],
    });
  });
}
