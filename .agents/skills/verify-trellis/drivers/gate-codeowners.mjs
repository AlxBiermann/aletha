// Driver of features/gate-codeowners.md: `trellis gate codeowners`. Contract: ../SKILL.md.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectRun, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["codeowners/policy.json", "codeowners/CODEOWNERS"];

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
    mkdirSync(join(dir, ".trellis"));
    cpSync(join(dir, "policy.json"), join(dir, ".trellis/policy.json"));
    expectRun({
      label: "--check without --policy reads .trellis/policy.json and accepts the rendering",
      args: ["gate", "codeowners", "--check", "CODEOWNERS"],
      cwd: dir,
      exit: 0,
      includes: ["codeowners ok: CODEOWNERS\n"],
    });
    writeFileSync(join(dir, "stale"), `${expected}/docs/ @someone\n`);
    expectRun({
      label: "--check names the first line of a stale file",
      args: ["gate", "codeowners", "--policy", "policy.json", "--check", "stale"],
      cwd: dir,
      exit: 1,
      includes: [
        `codeowners: stale differs from the rendering of policy.json at line ${expected.split("\n").length}\n`,
        '  found:    "/docs/ @someone"\n',
        "  fix: trellis gate codeowners --policy policy.json > stale\n",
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
