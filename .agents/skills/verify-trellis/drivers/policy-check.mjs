// Driver of features/policy-check.md: `trellis policy check`. Contract: ../SKILL.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, expectRun, withFixtures } from "../scripts/drive.mjs";

export const fixtures = [
  "policy/valid/.trellis/policy.json",
  "policy/invalid/.trellis/policy.json",
  "codeowners/policy.json",
];

export default function drive() {
  withFixtures(["policy/valid", "policy/invalid"], (valid, invalid) => {
    expectRun({
      label: "valid policy is accepted",
      args: ["policy", "check"],
      cwd: valid,
      exit: 0,
      includes: ["policy ok: .trellis/policy.json"],
    });
    expectRun({
      label: "policy without protectedPaths is rejected",
      args: ["policy", "check"],
      cwd: invalid,
      exit: 1,
      includes: ["policy invalid: .trellis/policy.json", "protectedPaths"],
    });
    const owned = JSON.parse(readFileSync(join(FIXTURES, "codeowners/policy.json"), "utf8"));
    writeFileSync(join(valid, "code-owner.json"), JSON.stringify(owned));
    expectRun({
      label: "policy with codeOwner and agentPaths is accepted",
      args: ["policy", "check", "code-owner.json"],
      cwd: valid,
      exit: 0,
      includes: ["policy ok: code-owner.json"],
    });
    delete owned.agentPaths;
    writeFileSync(join(valid, "owner-only.json"), JSON.stringify(owned));
    expectRun({
      label: "policy with codeOwner but without agentPaths is rejected",
      args: ["policy", "check", "owner-only.json"],
      cwd: valid,
      exit: 1,
      includes: ["policy invalid: owner-only.json\n", "  agentPaths: required with codeOwner\n"],
    });
  });
}
