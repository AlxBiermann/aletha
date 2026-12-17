import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { parseWorkflowYaml } from "../../ci/workflow-yaml.mjs";
import { textHash } from "../../lib/evidence-bundle.mjs";
import { loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { freezeCriteria, normaliseCriteria, recordCriteriaChange } from "../criteria.mjs";

/** The hash `start` freezes for a body (frozen-criteria.mjs). */
const criteriaHash = (text) => textHash(normaliseCriteria(text));

/** The pattern the `Proof criteria coverage` step of gate.yml asserts the last line against (#61). */
function stepResultLine() {
  const workflow = parseWorkflowYaml(
    readFileSync(join(ROOT, ".github/workflows/gate.yml"), "utf8"),
  );
  const step = workflow.jobs.gate.steps.find((s) => s.name === "Proof criteria coverage");
  return new RegExp(/^\s*line='(.+)'$/m.exec(step.run)[1]);
}

describe("coverage --root", () => {
  const ticket = join(import.meta.dirname, "..", "..", "ticket.mjs");
  // coverage judges with this repo's policy: these tests hold for any branchPrefix.
  const PREFIX = loadPolicy().branchPrefix;
  // Outside GitHub Actions, so the branch comes from the checkout, never GITHUB_HEAD_REF.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: "1" };
  const coverage = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [ticket, "coverage", ...args], {
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });

  it("rejects a root that is not a directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-coverage-"));
    try {
      writeFileSync(join(dir, "file"), "");
      for (const root of [join(dir, "missing"), join(dir, "file")]) {
        const result = coverage(["--root", root]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`${root} is not a directory`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the branch of the root, not of the cwd", () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-coverage-"));
    try {
      initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
      const result = coverage(["--root", dir]);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        `coverage: not on a ticket branch (${PREFIX}<N>-…), nothing to check\n`,
      );
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the bundle of the root's <prefix><N>-… branch against issue N", () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-coverage-"));
    try {
      initScratchGit({ cwd: dir, env, quiet: true, branch: `${PREFIX}7-probe` });
      // A stub `gh` that answers `issue view 7` with two proof criteria.
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const issue = {
        number: 7,
        title: "probe",
        body: "## Proof criteria\n\n- [ ] **P1** one\n- [ ] **P2** two\n",
        state: "OPEN",
        url: "https://example.invalid/7",
        labels: [],
      };
      writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(issue)}\nEOF\n`);
      chmodSync(join(bin, "gh"), 0o755);
      const stubbed = { PATH: `${bin}:${process.env.PATH}` };

      const none = coverage(["--root", dir], stubbed);
      expect(none.stderr).toContain("no evidence for P1, P2 of #7");
      expect(none.status).toBe(1);

      const run = (id) => ({
        id,
        claim: "probe",
        command: "true",
        expectExit: 0,
        exitCode: 0,
        transcript: `.aletha/evidence/7/${id}.txt`,
        sourceHash: "a".repeat(64),
      });
      const evidenceDir = join(dir, ".aletha", "evidence", "7");
      const bundle = (runs) => {
        for (const r of runs) writeFileSync(join(dir, r.transcript), "");
        writeFileSync(
          join(evidenceDir, "evidence.json"),
          JSON.stringify({ schema: 1, issue: 7, runs }),
        );
      };
      mkdirSync(evidenceDir, { recursive: true });
      bundle([run("P1")]);
      const partial = coverage(["--root", dir], stubbed);
      expect(partial.stderr).toContain("no evidence for P2 of #7");
      expect(partial.status).toBe(1);

      bundle([run("P1"), run("P2")]);
      const writeCriteria = (record) =>
        writeFileSync(join(evidenceDir, "criteria.json"), JSON.stringify(record));
      const at = "2026-11-18";
      const frozen = freezeCriteria({ issue: 7, criteria: normaliseCriteria(issue.body), at });
      writeCriteria(frozen);
      const full = coverage(["--root", dir], stubbed);
      expect(full.stderr).toBe("");
      expect(full.stdout).toBe(
        "coverage: P1, P2 captured for #7\ncoverage: proof criteria are the ones frozen at start\n",
      );
      expect(full.status).toBe(0);

      const before = freezeCriteria({
        issue: 7,
        criteria: "- [ ] **P1** one\n- [ ] **P2** zwei",
        at,
      });
      writeCriteria(before);
      const changed = coverage(["--root", dir], stubbed);
      expect(changed.stderr).toContain("the proof criteria of #7 changed after start");
      expect(changed.stderr).toContain('ship --criteria-changed "<reason>"');
      expect(changed.status).toBe(1);

      const liveHash = criteriaHash(issue.body);
      writeCriteria(recordCriteriaChange(before, { liveHash, reason: "P2 in English", at }));
      const recorded = coverage(["--root", dir], stubbed);
      expect(recorded.stderr).toBe("");
      expect(recorded.stdout).toContain(
        "coverage: proof criteria are changed after start: P2 in English\n",
      );
      expect(recorded.status).toBe(0);

      writeCriteria({ ...frozen, criteria: "- [ ] **P1** one" });
      const tampered = coverage(["--root", dir], stubbed);
      expect(tampered.stderr).toContain("the frozen proof criteria of #7 are invalid");
      expect(tampered.stderr).toContain('"hash" is not the sha256 of "criteria"');
      expect(tampered.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ends with the result line the CI step asserts, on a ticket branch and off one", () => {
    const pattern = stepResultLine();
    const last = (result) => result.stdout.trimEnd().split("\n").at(-1);
    const dir = mkdtempSync(join(tmpdir(), "aletha-coverage-"));
    try {
      initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
      const off = coverage(["--root", dir]);
      expect(off.status).toBe(0);
      expect(last(off)).toBe(`coverage: not on a ticket branch (${PREFIX}<N>-…), nothing to check`);
      expect(last(off)).toMatch(pattern);
      execFileSync("git", ["checkout", "-q", "-b", `${PREFIX}7-probe`], { cwd: dir, env });
      const body = "## Proof criteria\n\n- [ ] **P1** one\n";
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const issue = {
        number: 7,
        title: "probe",
        body,
        state: "OPEN",
        url: "https://x",
        labels: [],
      };
      writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(issue)}\nEOF\n`);
      chmodSync(join(bin, "gh"), 0o755);
      const evidenceDir = join(dir, ".aletha", "evidence", "7");
      mkdirSync(evidenceDir, { recursive: true });
      const transcript = ".aletha/evidence/7/P1.txt";
      writeFileSync(join(dir, transcript), "");
      const run = { id: "P1", claim: "probe", command: "true", expectExit: 0, exitCode: 0 };
      const runs = [{ ...run, transcript, sourceHash: "a".repeat(64) }];
      writeFileSync(
        join(evidenceDir, "evidence.json"),
        JSON.stringify({ schema: 1, issue: 7, runs }),
      );
      const criteria = normaliseCriteria(body);
      const frozen = freezeCriteria({ issue: 7, criteria, at: "2026-11-26" });
      writeFileSync(join(evidenceDir, "criteria.json"), JSON.stringify(frozen));
      const on = coverage(["--root", dir], { PATH: `${bin}:${process.env.PATH}` });
      expect(on.stderr).toBe("");
      expect(on.status).toBe(0);
      expect(last(on)).toBe("coverage: proof criteria are the ones frozen at start");
      expect(last(on)).toMatch(pattern);
      expect("coverage: P1 captured for #7").not.toMatch(pattern);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
