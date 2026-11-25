// Driver of features/level.md: `aletha level`. Contract: ../SKILL.md.
import { cpSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  expectExact,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "metrics/history/1/evidence.json",
  "metrics/history/1/P1.txt",
  "metrics/history/1/P2.txt",
  "metrics/history/4/evidence.json",
  "metrics/history/4/P1.txt",
  "metrics/github/snapshot.json",
];

const SNAPSHOT_LINE =
  "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z; not compared: no GitHub origin remote";
const EMPTY_COLUMNS = "empty columns: `aletha metrics summary` with the same options says why";
const FLAKE_EMPTY = "  [not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)";

/**
 * The whole output for one day. The five criteria without a measurement and the level lines that
 * never change are written here once; each case gives its window line, the number of met criteria
 * of levels 0, 2 and 3, the four measured criterion lines and the demotion line.
 */
function report({ window, met, evidence, share, flake, revert, demotion, empty = false }) {
  return [
    window,
    `level 0 Verified: ${met[0]} of 2 criteria met`,
    "  [not measured] the verify skill ran end to end: no measurement defined",
    evidence,
    "level 1 Guarded: 0 of 3 criteria met",
    "  [not measured] presets in baseline mode: no measurement defined",
    "  [not measured] stop gate active: no measurement defined",
    "  [not measured] required checks active: no measurement defined",
    `level 2 Proven: ${met[1]} of 3 criteria met`,
    share,
    "  [not measured] ≥ 1 correction class enforced as a check: no measurement defined",
    flake,
    `level 3 Parallel: ${met[2]} of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents`,
    revert,
    "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
    "reached: none (level 0 is open)",
    demotion,
    ...(empty ? [EMPTY_COLUMNS] : []),
    "",
  ].join("\n");
}

/** Copies the fixture bundle of `issue` into `.aletha/evidence/<issue>/` of `repo`. */
function addBundle(repo, issue) {
  cpSync(
    join(FIXTURES, "metrics/history", String(issue)),
    join(repo, ".aletha/evidence", String(issue)),
    { recursive: true },
  );
}

/**
 * The history of the `metrics-summary` driver with fixed dates and identity: three changes (a and
 * b with a bundle, c without), the revert of c merged at 11-05 00:00:00Z, an unresolved revert on
 * 11-06, and the re-land of c on 11-07.
 */
function buildHistory(repo) {
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  addBundle(repo, 1);
  commitAt(repo, "feat: a (#1)", "2026-11-02T10:00:00+01:00", { "a.txt": "a\n" });
  addBundle(repo, 4);
  commitAt(repo, "feat: b (#4)", "2026-11-03T09:00:00Z", { "b.txt": "b\n" });
  const c = commitAt(repo, "feat: c (#3)", "2026-11-03T23:59:59Z", { "c.txt": "c\n" });
  gitAt(["revert", "--no-edit", c], repo, "2026-11-05T00:00:00Z");
  const revert = gitAt(["rev-parse", "HEAD"], repo, "2026-11-05T00:00:00Z");
  commitAt(repo, 'Revert "feat: z"', "2026-11-06T09:00:00Z", { "z.txt": "z\n" });
  gitAt(["revert", "--no-edit", revert], repo, "2026-11-07T09:00:00Z");
}

export default function drive() {
  const repo = makeTempDir();
  buildHistory(repo);
  expectExact({
    label:
      "a reverted change: met, open and unmeasured criteria each with the value, no level reached, the demotion rule triggered; exit 0",
    args: ["level", "--until", "2026-11-06"],
    cwd: repo,
    exit: 0,
    out: report({
      window: "2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 3 changes",
      met: [1, 0, 0],
      evidence: "  [met] first PR with evidence merged: evidence_changes 2 (needs >= 1)",
      share: "  [open] evidence share ≥ 90 %: evidence_share 0.6667 (needs >= 0.9)",
      flake: FLAKE_EMPTY,
      revert: "  [open] revert rate ≤ 2 % over 30 days: revert_rate 0.3333 (needs <= 0.02)",
      demotion:
        "demotion to level 2: triggered (revert_rate 0.3333 > 0.02; flake_rate not measured)",
      empty: true,
    }),
  });
  expectExact({
    label: "the day of the re-land: the revert rate is met again and the rule is not triggered",
    args: ["level", "--until", "2026-11-07"],
    cwd: repo,
    exit: 0,
    out: report({
      window: "2026-11-07: 30 days, 2026-10-09 to 2026-11-07, 3 changes",
      met: [1, 0, 1],
      evidence: "  [met] first PR with evidence merged: evidence_changes 2 (needs >= 1)",
      share: "  [open] evidence share ≥ 90 %: evidence_share 0.6667 (needs >= 0.9)",
      flake: FLAKE_EMPTY,
      revert: "  [met] revert rate ≤ 2 % over 30 days: revert_rate 0.0000 (needs <= 0.02)",
      demotion: "demotion to level 2: not triggered (revert_rate 0.0000; flake_rate not measured)",
      empty: true,
    }),
  });
  expectExact({
    label: "--window 1 on a day without changes: the count is open at 0, the rates are empty",
    args: ["level", "--until", "2026-11-08", "--window", "1"],
    cwd: repo,
    exit: 0,
    out: report({
      window: "2026-11-08: 1 day, 2026-11-08 to 2026-11-08, 0 changes",
      met: [0, 0, 0],
      evidence: "  [open] first PR with evidence merged: evidence_changes 0 (needs >= 1)",
      share: "  [not measured] evidence share ≥ 90 %: evidence_share is empty (needs >= 0.9)",
      flake: FLAKE_EMPTY,
      revert:
        "  [not measured] revert rate ≤ 2 % over 30 days: revert_rate is empty (needs <= 0.02)",
      demotion:
        "demotion to level 2: not triggered (revert_rate not measured; flake_rate not measured)",
      empty: true,
    }),
  });
  driveGithub(repo);
  expectExact({
    label: "an impossible date is refused with the reader's line, naming the option",
    args: ["level", "--until", "2026-02-30"],
    cwd: repo,
    exit: 1,
    out: 'metrics summary: --until must be a real date YYYY-MM-DD from 1970-01-01 on, got "2026-02-30"\n',
  });
  expectExact({
    label: "a --github file that does not exist is refused, naming the file and the fix",
    args: ["level", "--github", "missing.json"],
    cwd: repo,
    exit: 1,
    out: [
      "metrics summary: cannot read --github missing.json: no such file",
      "fix: write it with `aletha metrics fetch --since <YYYY-MM-DD> --out missing.json`",
      "",
    ].join("\n"),
  });
}

/**
 * The flake rate from `fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05): 7
 * counted CI attempts on 11-01 and 11-02, 2 of them flaky. A window the snapshot covers has the
 * rate; the 30-day window starts before the snapshot's `since` and has none.
 */
function driveGithub(repo) {
  cpSync(join(FIXTURES, "metrics/github/snapshot.json"), join(repo, "github.json"));
  const args = ["level", "--until", "2026-11-02", "--github", "github.json"];
  const evidence = "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)";
  const share = "  [met] evidence share ≥ 90 %: evidence_share 1.0000 (needs >= 0.9)";
  const revert = "  [met] revert rate ≤ 2 % over 30 days: revert_rate 0.0000 (needs <= 0.02)";
  expectExact({
    label:
      "--github --window 2: the snapshot's line first, the flake rate open at 0.2857, the demotion rule triggered by it",
    args: [...args, "--window", "2"],
    cwd: repo,
    exit: 0,
    out: `${SNAPSHOT_LINE}\n\n${report({
      window: "2026-11-02: 2 days, 2026-11-01 to 2026-11-02, 1 change",
      met: [1, 1, 1],
      evidence,
      share,
      flake: "  [open] flake rate < 2 %: flake_rate 0.2857 (needs < 0.02)",
      revert,
      demotion: "demotion to level 2: triggered (revert_rate 0.0000; flake_rate 0.2857 > 0.02)",
    })}`,
  });
  expectExact({
    label:
      "--github with the table's 30-day window, which starts before the snapshot: the flake rate is empty",
    args,
    cwd: repo,
    exit: 0,
    out: `${SNAPSHOT_LINE}\n\n${report({
      window: "2026-11-02: 30 days, 2026-10-04 to 2026-11-02, 1 change",
      met: [1, 1, 1],
      evidence,
      share,
      flake: FLAKE_EMPTY,
      revert,
      demotion: "demotion to level 2: not triggered (revert_rate 0.0000; flake_rate not measured)",
      empty: true,
    })}`,
  });
}
