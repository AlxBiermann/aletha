// Driver of features/policy-check.md: `aletha policy check`. Contract: ../SKILL.md.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, expectRun, withFixtures } from "../scripts/drive.mjs";

const AUTO_MERGE_OFF = "policy/cases/valid/auto-merge-off-without-override.json";
const AUTO_MERGE_ON = "policy/cases/invalid/autoMerge.override--missing-when-enabled.json";

export const fixtures = [
  "policy/valid/.aletha/policy.json",
  "policy/invalid/.aletha/policy.json",
  "codeowners/policy.json",
  AUTO_MERGE_OFF,
  AUTO_MERGE_ON,
];

function checkDecisionModel(cwd) {
  const path = join(cwd, ".aletha/policy.json");
  const policy = JSON.parse(readFileSync(path, "utf8"));
  policy.decisionModel = { provider: "local", model: "kev-latest", baseUrl: "http://[::1]:8009" };
  writeFileSync(path, JSON.stringify(policy));
  expectRun({
    label: "local decision model on loopback is accepted",
    args: ["policy", "check"],
    cwd,
    exit: 0,
    includes: ["policy ok: .aletha/policy.json"],
  });
  policy.decisionModel.baseUrl = "https://localhost.example:8009";
  writeFileSync(path, JSON.stringify(policy));
  expectRun({
    label: "local decision model on a remote host is rejected",
    args: ["policy", "check"],
    cwd,
    exit: 1,
    includes: ["policy invalid: .aletha/policy.json\n", "  decisionModel.baseUrl: "],
  });
}

export default function drive() {
  withFixtures(["policy/valid", "policy/invalid"], (valid, invalid) => {
    expectRun({
      label: "valid policy is accepted",
      args: ["policy", "check"],
      cwd: valid,
      exit: 0,
      includes: ["policy ok: .aletha/policy.json"],
    });
    expectRun({
      label: "policy without protectedPaths is rejected",
      args: ["policy", "check"],
      cwd: invalid,
      exit: 1,
      includes: ["policy invalid: .aletha/policy.json", "protectedPaths"],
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
    copyFileSync(join(FIXTURES, AUTO_MERGE_OFF), join(valid, "auto-merge-off.json"));
    expectRun({
      label: "policy with auto-merge off and no override is accepted",
      args: ["policy", "check", "auto-merge-off.json"],
      cwd: valid,
      exit: 0,
      includes: ["policy ok: auto-merge-off.json"],
    });
    copyFileSync(join(FIXTURES, AUTO_MERGE_ON), join(valid, "auto-merge-on.json"));
    expectRun({
      label: "policy with auto-merge on and no override is rejected",
      args: ["policy", "check", "auto-merge-on.json"],
      cwd: valid,
      exit: 1,
      includes: ["policy invalid: auto-merge-on.json\n", "  autoMerge.override: "],
    });
    checkDecisionModel(valid);
  });
}
