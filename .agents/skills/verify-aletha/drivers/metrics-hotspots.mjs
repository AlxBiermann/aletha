// Driver of features/metrics-hotspots.md: `aletha metrics hotspots`. Contract: ../SKILL.md.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  OWNER_MARKER,
  commitAt,
  expectExact,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

// The driver builds its history in an empty temp repo; it reads nothing under `fixtures/`.
export const fixtures = [];

const BASELINE = `${JSON.stringify({ schema: 1, counts: { "src/hot.js": { complexity: 1, "max-lines": 1 } } })}\n`;
const RANGE = ["--until", "2026-11-10", "--window", "7"];
const NO_FINDINGS = "not measured: findings (no review record merged in the window)";

/** The text of a valid review record of `issue` with one finding per `[severity, file]`. */
function review(issue, findings) {
  const record = {
    schema: 1,
    issue,
    reviewer: "omp task Review",
    changedHash: "a".repeat(64),
    verdict: "approve",
    findings: findings.map(([severity, file]) => ({
      severity,
      file,
      line: 1,
      summary: "a finding",
      ...(severity === "major" ? { resolution: "fixed" } : {}),
    })),
  };
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * Builds the history of features/metrics-hotspots.md with fixed dates and identity; the window
 * of `RANGE` is 11-04 to 11-10. Returns the SHAs of `main` and of the branch `broken`.
 */
function buildHistory(repo) {
  initRepo(repo, [OWNER_MARKER]);
  mkdirSync(join(repo, "src"));
  for (const issue of [3, 4, 5, 6]) {
    mkdirSync(join(repo, `.aletha/evidence/${String(issue)}`), { recursive: true });
  }
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", {
    "README.md": "widgets\n",
    ".aletha/baseline.json": BASELINE,
  });
  commitAt(repo, "feat: old (#1)", "2026-11-03T23:59:59Z", { "src/old.js": "old\n" });
  commitAt(repo, "feat: hot (#2)", "2026-11-04T00:00:00Z", {
    "src/hot.js": "hot 1\n",
    "src/tmp.js": "tmp\n",
  });
  commitAt(repo, "feat: hot again (#3)", "2026-11-05T09:00:00Z", {
    "src/hot.js": "hot 2\n",
    ".aletha/evidence/3/evidence.json": "{}\n",
    ".aletha/evidence/3/review.json": review(3, [
      ["major", "src/hot.js"],
      ["nit", "src/hot.js"],
    ]),
  });
  rmSync(join(repo, "src/tmp.js"));
  commitAt(repo, "feat: cold (#4)", "2026-11-06T09:00:00Z", {
    "src/cold.js": "cold\n",
    ".aletha/evidence/4/review.json": review(4, [["major", "src/hot.js"]]),
  });
  commitAt(repo, "feat: hot once more (#5)", "2026-11-10T23:59:59Z", {
    "src/hot.js": "hot 3\n",
    ".aletha/evidence/5/review.json": '{ "schema": 1 }\n',
  });
  const main = commitAt(repo, "feat: cold later (#6)", "2026-11-11T00:00:00Z", {
    "src/cold.js": "cold 2\n",
    ".aletha/evidence/6/review.json": review(6, [["major", "src/cold.js"]]),
  });
  gitAt(["switch", "-q", "-c", "broken"], repo, "2026-11-12T09:00:00Z");
  const broken = commitAt(repo, "chore: break the baseline", "2026-11-12T09:00:00Z", {
    ".aletha/baseline.json": "{ not json\n",
  });
  gitAt(["switch", "-q", "main"], repo, "2026-11-12T09:00:00Z");
  return { main, broken };
}

export default function drive() {
  const repo = makeTempDir();
  const { main, broken } = buildHistory(repo);
  const s = (sha) => sha.slice(0, 7);
  expectExact({
    label:
      "text: both window borders in, the day before and after out; evidence left out; a deleted path counted as gone; blocker and major findings of the window's review records",
    args: ["metrics", "hotspots", ...RANGE],
    cwd: repo,
    exit: 0,
    out: [
      `hotspots: 2026-11-04 to 2026-11-10 (7 days) at ${s(main)}: 4 changes, 2 files`,
      "src/hot.js changes=3 bytes=6 violations=2 findings=2",
      "src/cold.js changes=1 bytes=7 violations=0 findings=0",
      "1 changed paths are no longer a regular file in the tree",
      "review records: 2 of 3 read",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "csv: the contract header, every row, bytes at the ref",
    args: ["metrics", "hotspots", ...RANGE, "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      "path,changes,bytes,violations,findings",
      "src/hot.js,3,6,2,2",
      "src/cold.js,1,7,0,0",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "a baseline that does not parse at the ref leaves violations unmeasured",
    args: ["metrics", "hotspots", "--ref", "broken", ...RANGE],
    cwd: repo,
    exit: 0,
    out: [
      `hotspots: 2026-11-04 to 2026-11-10 (7 days) at ${s(broken)}: 4 changes, 2 files`,
      "src/hot.js changes=3 bytes=6 violations=- findings=2",
      "src/cold.js changes=1 bytes=7 violations=- findings=0",
      "1 changed paths are no longer a regular file in the tree",
      "review records: 2 of 3 read",
      `not measured: violations (no readable .aletha/baseline.json at ${s(broken)})`,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "a window without changes prints the window line and that findings were not measured",
    args: ["metrics", "hotspots", "--until", "2026-11-09", "--window", "2"],
    cwd: repo,
    exit: 0,
    out: `hotspots: 2026-11-08 to 2026-11-09 (2 days) at ${s(main)}: 0 changes, 0 files\n${NO_FINDINGS}\n`,
  });
  expectExact({
    label: "a window of zero days is refused",
    args: ["metrics", "hotspots", "--window", "0"],
    cwd: repo,
    exit: 1,
    out: 'metrics hotspots: --window must be a whole number from 1 to 3660, got "0"\n',
  });
  expectExact({
    label: "an unknown ref is refused",
    args: ["metrics", "hotspots", "--ref", "no-such-ref"],
    cwd: repo,
    exit: 1,
    out: 'metrics hotspots: unknown ref "no-such-ref"; name a branch, tag or commit of this repository\n',
  });
}
