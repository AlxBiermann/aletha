// Driver of features/gate-protected-paths.md: `trellis gate protected-paths`. Contract: ../SKILL.md.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  FIXTURES,
  ROOT,
  expectRun,
  node,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "protected-paths/repo/.trellis/policy.json",
  "protected-paths/repo/lists/hits.txt",
  "protected-paths/repo/lists/clean.txt",
  "protected-paths/repo/policies/no-protected-paths.json",
  "protected-paths/repo/policies/unsupported-glob.json",
  "protected-paths/lists.json",
  "protected-paths/agent-paths-policy.json",
];

/**
 * Runs Stage 0's `tools/gate/checks/protected-paths.mjs` (which always reads this repo's policy)
 * and `trellis gate protected-paths` with a copy of that policy on the same file list in `dir`
 * (`-z`: NUL-separated); asserts that exit code, stdout and stderr are identical byte for byte,
 * and the exit code is `exit` (`null`: 0 or 1, the two result shapes).
 */
function expectSameAsStage0(dir, list, exit, nul = false) {
  const stage0Script = "tools/gate/checks/protected-paths.mjs";
  const policy = "repo-policy.json";
  const z = nul ? ["-z"] : [];
  const shownZ = nul ? " -z" : "";
  cpSync(join(ROOT, ".trellis/policy.json"), join(dir, policy));
  const runs = [
    {
      shown: `node ${stage0Script} --files-from ${list}${shownZ}   (cwd: temp copy)`,
      result: node([join(ROOT, stage0Script), "--files-from", list, ...z], dir),
    },
    {
      shown: `trellis gate protected-paths --files-from ${list}${shownZ} --policy ${policy}   (cwd: temp copy, ${policy} = this repo's .trellis/policy.json)`,
      result: node(
        [BIN, "gate", "protected-paths", "--files-from", list, ...z, "--policy", policy],
        dir,
      ),
    },
  ];
  console.log(`## Stage 0 and trellis agree on ${list}${shownZ} with this repo's policy`);
  for (const { shown, result } of runs) {
    console.log(`$ ${shown}`);
    process.stdout.write(result.stdout + result.stderr);
    console.log(`exit ${result.code}`);
  }
  const [stage0, product] = runs.map((run) => run.result);
  const problems = [];
  if (exit === null ? product.code !== 0 && product.code !== 1 : product.code !== exit) {
    problems.push(`expected exit ${exit ?? "0 or 1"}, got ${product.code}`);
  }
  for (const key of ["code", "stdout", "stderr"]) {
    if (stage0[key] !== product[key]) problems.push(`${key} differs from Stage 0`);
  }
  if (problems.length > 0) throw new DriveFailure(`${list}: ${problems.join("; ")}`);
  console.log("ok\n");
}

export default function drive() {
  withFixtures(["protected-paths/repo"], (repo) => {
    expectRun({
      label: "protected files are listed with their first matching pattern, ignoring case",
      args: ["gate", "protected-paths", "--files-from", "lists/hits.txt"],
      cwd: repo,
      exit: 1,
      includes: [
        "protected paths touched; this change needs a human merge:\n",
        ".github/workflows/gate.yml ← .github/**\n",
        "Tools/hooks/stop.mjs ← tools/**\n",
        "a/.hidden/tsconfig.json ← **/tsconfig*.json\n",
      ],
    });
    expectRun({
      label: "no protected file: the checked files are counted, blank lines skipped",
      args: ["gate", "protected-paths", "--files-from", "lists/clean.txt"],
      cwd: repo,
      exit: 0,
      includes: ["no protected paths touched (2 files checked)\n"],
    });
    expectRun({
      label: "policy without protectedPaths is rejected with its key path",
      args: [
        "gate",
        "protected-paths",
        "--files-from",
        "lists/clean.txt",
        "--policy",
        "policies/no-protected-paths.json",
      ],
      cwd: repo,
      exit: 1,
      includes: ["policy invalid: policies/no-protected-paths.json", "\n  protectedPaths: "],
    });
    expectRun({
      label: "policy with unsupported glob syntax is rejected with the item's key path",
      args: [
        "gate",
        "protected-paths",
        "--files-from",
        "lists/clean.txt",
        "--policy",
        "policies/unsupported-glob.json",
      ],
      cwd: repo,
      exit: 1,
      includes: ["\n  protectedPaths.1: unsupported glob syntax"],
    });
    expectRun({
      label: "missing --files-from is rejected",
      args: ["gate", "protected-paths"],
      cwd: repo,
      exit: 1,
      includes: ["--files-from"],
    });
    // NUL-separated lists (`-z`) are written here: their names hold line terminators. A file
    // name never does, so the lists live in files with plain names. The clean names stay inside
    // this repo's `agentPaths`, so the Stage 0 comparison below finds them clean too.
    writeFileSync(join(repo, "lists/hits.nul"), "tools/x\r\0.github/a\nb.yml\0 README.md \0");
    writeFileSync(join(repo, "lists/clean.nul"), "README.md\0docs/ x.md \0docs/a\nb.md\0");
    expectRun({
      label: "-z: names are verbatim; one with a control character is printed JSON-quoted",
      args: ["gate", "protected-paths", "--files-from", "lists/hits.nul", "-z"],
      cwd: repo,
      exit: 1,
      includes: [
        "protected paths touched; this change needs a human merge:\n",
        '"tools/x\\r" ← tools/**\n',
        '".github/a\\nb.yml" ← .github/**\n',
      ],
    });
    expectRun({
      label: "-z: no protected file, records are counted, not lines",
      args: ["gate", "protected-paths", "--files-from", "lists/clean.nul", "-z"],
      cwd: repo,
      exit: 0,
      includes: ["no protected paths touched (3 files checked)\n"],
    });
    expectRun({
      label: "a NUL-separated list without -z is rejected, not read as one name",
      args: ["gate", "protected-paths", "--files-from", "lists/hits.nul"],
      cwd: repo,
      exit: 1,
      includes: ["protected-paths: the list holds a NUL byte; pass -z to read it NUL-separated\n"],
    });
    expectSameAsStage0(repo, "lists/hits.txt", 1);
    expectSameAsStage0(repo, "lists/clean.txt", 0);
    expectSameAsStage0(repo, "lists/missing.txt", 1);
    expectSameAsStage0(repo, "lists/hits.nul", 1, true);
    expectSameAsStage0(repo, "lists/clean.nul", 0, true);
    expectSameAsStage0(repo, "lists/missing.txt", 1, true);
    const { lists } = JSON.parse(
      readFileSync(join(FIXTURES, "protected-paths/lists.json"), "utf8"),
    );
    lists.forEach(({ nul, list }, index) => {
      const file = `lists/shared-${index + 1}`;
      writeFileSync(join(repo, file), list);
      expectSameAsStage0(repo, file, null, nul);
    });
    cpSync(
      join(FIXTURES, "protected-paths/agent-paths-policy.json"),
      join(repo, "policies/agent-paths.json"),
    );
    writeFileSync(
      join(repo, "lists/agent-paths.txt"),
      "Packages/a.ts\npackages/core/src/a.ts\n.gitignore\npackages/cli/tsconfig.json\n",
    );
    expectRun({
      label: "agentPaths: a case variant and an unlisted root file are outside; protected wins",
      args: [
        "gate",
        "protected-paths",
        "--files-from",
        "lists/agent-paths.txt",
        "--policy",
        "policies/agent-paths.json",
      ],
      cwd: repo,
      exit: 1,
      includes: [
        "protected paths touched; this change needs a human merge:\n" +
          "Packages/a.ts ← (outside agentPaths)\n" +
          ".gitignore ← (outside agentPaths)\n" +
          "packages/cli/tsconfig.json ← **/tsconfig*.json\n",
      ],
    });
    writeFileSync(join(repo, "lists/agent-paths-clean.txt"), "packages/core/src/a.ts\n");
    expectRun({
      label: "agentPaths: a file inside the allowlist passes",
      args: [
        "gate",
        "protected-paths",
        "--files-from",
        "lists/agent-paths-clean.txt",
        "--policy",
        "policies/agent-paths.json",
      ],
      cwd: repo,
      exit: 0,
      includes: ["no protected paths touched (1 files checked)\n"],
    });
  });
}
