// What this repository relies on in the vendored bundle (`tools/vendor/aletha.mjs`) beyond the
// calls bundle-callers.test.mjs pins: rules that were in `packages/` before they were in the bundle
// that judges here. A bundle older than the rule fails here and not on a pull request.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { runBundle } from "./bundle.mjs";
import { ROOT } from "./sh.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp folder that holds `files` (path → text). */
function folder(files) {
  const dir = mkdtempSync(join(tmpdir(), "aletha-bundle-contract-"));
  temps.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe("the vendored bundle", () => {
  it("ends a check group without a row in failure, never in a conclusion a required check accepts", () => {
    const row = (id, group) => ({ id, phase: "static", group, run: "true" });
    const checks = [row("lint", "guardrails"), row("proofs", "evidence")];
    const dir = folder({ ".aletha/gate.json": JSON.stringify({ schema: 1, checks }) });
    const results = join(dir, "results.json");
    expect(runBundle(["gate", "run", "--results", results], dir)).toMatchObject({ code: 0 });
    const { groups } = JSON.parse(readFileSync(results, "utf8"));
    expect(groups.map(({ name, conclusion }) => [name, conclusion])).toEqual([
      ["aletha/guardrails", "success"],
      ["aletha/evidence", "success"],
      ["aletha/feature-map", "failure"],
    ]);
  });

  it("collects the findings of a review record that lists its rounds", () => {
    const { base, cases } = JSON.parse(
      readFileSync(join(ROOT, "fixtures", "review", "cases.json"), "utf8"),
    );
    const { set } = cases.find(({ name }) => name === "rounds: two passes, then a delta");
    const dir = folder({
      ".aletha/evidence/7/review.json": JSON.stringify({ ...base, ...set }),
      ".aletha/corrections.jsonl": "",
    });
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    };
    initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
    execFileSync("git", ["add", "."], { cwd: dir, env });
    execFileSync("git", ["commit", "-q", "-m", "feat: a (#1)"], { cwd: dir, env });
    const result = runBundle(["correct", "collect", "--since", "2026-01-01"], dir);
    expect(result).toMatchObject({ code: 0 });
    expect(result.stdout).toContain("1 review finding");
  });
});
