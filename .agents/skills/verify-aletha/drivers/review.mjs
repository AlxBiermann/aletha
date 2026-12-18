// A tracked policy, a real task branch and an independently captured evidence change key.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  aletha,
  expectExact,
  expectRun,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const policy = "policy/cases/valid/tracker-local-without-board.json";
export const fixtures = [policy];

export default function drive() {
  const cwd = join(makeTempDir(), "app");
  const dir = join(cwd, ".aletha");
  mkdirSync(dir, { recursive: true });
  initRepo(cwd, []);
  copyFileSync(join(FIXTURES, policy), join(dir, "policy.json"));
  const { branchPrefix } = JSON.parse(readFileSync(join(dir, "policy.json"), "utf8"));
  const checks = [{ id: "review", use: "aletha/review" }];
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ schema: 1, checks }));
  const commit = () => {
    git(["add", "-A"], cwd);
    git(["commit", "-qm", "change"], cwd);
  };
  commit();
  const args = ["review", "check"];
  const gate = ["gate", "run", "--phase", "static"];
  expectRun({
    cwd,
    label: "off a task branch",
    args,
    exit: 0,
    includes: ['review ok: not required (branch "main" is not '],
  });
  git(["switch", "-qc", `${branchPrefix}7-export`], cwd);
  expectRun({
    cwd,
    label: "empty diff",
    args: ["review", "hash"],
    exit: 1,
    includes: ["nothing to review"],
  });
  writeFileSync(join(cwd, "README.md"), "# Reports\n");
  commit();
  expectExact({
    cwd,
    label: "Markdown only",
    args,
    exit: 0,
    out: "review ok: not required (no changed file except *.md)\n",
  });
  const source = join(cwd, "export.js");
  writeFileSync(source, "export const rows = 1;\n");
  commit();
  const file = ".aletha/evidence/7/review.json";
  expectRun({
    cwd,
    label: "missing review",
    args: gate,
    exit: 1,
    includes: [`${file} is missing`, "review-task", "gate: RED (review)"],
  });
  expectRun({
    cwd,
    label: "capture a proof",
    args: ["evidence", "run", "P1", "rows", "--", "grep rows export.js"],
    exit: 0,
    includes: ["✔ P1"],
  });
  const { runs } = JSON.parse(readFileSync(join(dir, "evidence/7/evidence.json"), "utf8"));
  const { code, out } = aletha(["review", "hash"], cwd);
  console.log(`$ aletha review hash\n${out}exit ${code}`);
  if (code !== 0 || !/^[a-f0-9]{64}\n$/.test(out) || out.trim() !== runs[0].changeHash) {
    throw new DriveFailure("review hash does not match the recorded changeHash");
  }
  const finding = { severity: "blocker", file: "export.js", line: 1, summary: "missing rows" };
  const record = {
    schema: 1,
    issue: 7,
    reviewer: "second agent",
    changedHash: out.trim(),
    verdict: "changes-requested",
    findings: [finding],
  };
  const save = () => writeFileSync(join(cwd, file), JSON.stringify(record));
  save();
  expectRun({
    cwd,
    label: "unresolved blocker",
    args,
    exit: 1,
    includes: [file, "blocker finding has no resolution"],
  });
  finding.resolution = "ticket:#8";
  save();
  expectExact({
    cwd,
    label: "current review",
    args,
    exit: 0,
    out: "review ok: changes-requested by second agent, 1 finding, current\n",
  });
  expectRun({
    cwd,
    label: "the static gate accepts the record",
    args: gate,
    exit: 0,
    includes: ["✔ review", "gate: GREEN"],
  });
  writeFileSync(source, "export const rows = 2;\n");
  commit();
  expectRun({
    cwd,
    label: "stale review",
    args: gate,
    exit: 1,
    includes: [
      file,
      "changedHash is stale",
      "diff since the reviewed commit",
      "aletha review hash",
      "gate: RED (review)",
    ],
  });
}
