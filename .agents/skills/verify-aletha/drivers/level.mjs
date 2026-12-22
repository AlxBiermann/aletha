// Driver of features/level.md: `aletha level`. Contract: ../SKILL.md.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  OWNER_MARKER,
  aletha,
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
  "metrics/github/snapshot.json",
  "metrics/github/required-delos.json",
  "metrics/github/required-none.json",
  "level/repo/.agents/skills/verify-app/app.mjs",
  "level/repo/.agents/skills/verify-app/drivers/counter.mjs",
  "level/repo/.agents/skills/verify-app/features/counter.md",
  "level/repo/.aletha/baseline.json",
  "level/repo/.aletha/corrections.jsonl",
  "level/repo/.aletha/gate.json",
  "level/repo/.claude/settings.json",
];

const SKILL = ".agents/skills/verify-app";
const RECORD = `${SKILL}/features/counter.run.json`;
const UNTIL = ["--until", "2026-11-06"];
const SNAPSHOT_LINE =
  "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z; not compared: no GitHub origin remote";
const EMPTY_COLUMNS = "empty columns: `aletha metrics summary` with the same options says why";
const FLAKE_EMPTY = "  [not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)";
const SHARE = "  [open] evidence share ≥ 90 %:";
const REVERT = "revert rate ≤ 2 % over 30 days:";
const QUIET =
  "demotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)";

/** What the signal `gate-workflows` found in the workflow file. */
const WORKFLOW =
  'a pull_request trigger, "gate run --results" and "gate publish --results" in .github/workflows/aletha.yml';

/** The criterion lines of the signals that rest on files when the temp repository holds all their files. */
const SIGNALS = {
  verified:
    "  [met] the verify skill ran end to end: verified-features 1 (needs >= 1): 1 of 1 feature map(s) under .agents/skills/verify-<app>/features/<id>.md verified by their run record",
  baseline:
    '  [met] presets in baseline mode: ratchet-baseline 1 (needs >= 1): .aletha/baseline.json is valid, check "ratchet" of .aletha/gate.json runs ratchet check with --eslint-json, eslint.config.ratchet.mjs exists',
  hooks:
    "  [met] stop gate active: stop-hooks 1 (needs >= 1): the stop command is wired for claude (.claude/settings.json)",
  classes:
    "  [met] ≥ 1 correction class enforced as a check: enforced-classes 1 (needs >= 1): .aletha/corrections.jsonl: a gate:, ci: or hook: rule on loose-parse",
};

/** The `gate-workflows` detail when the workflow files decide: `why` no snapshot does. */
const byFiles = (why) =>
  `  [met] required checks active: gate-workflows 1 (needs >= 1): judged by the workflow files alone, ${why}: ${WORKFLOW}`;
const NO_SNAPSHOT = "no GitHub snapshot given";

const NO_RECORD = `  [open] the verify skill ran end to end: verified-features 0 (needs >= 1): ${SKILL}/features/counter.md: status verified without a run record that backs it (no record features/counter.run.json); none of 1 feature map(s) is verified by a run record`;

/** What the command prints under the levels once it read the signals: what none of them shows. */
const LIMITS = [
  "repository signals are files at the judged commit; not shown:",
  "  verified-features: does not show which revision of the app the recorded run drove, that the feature still passes, or that the command wrote the record (a record written by hand with the right hashes passes)",
  "  ratchet-baseline: does not show which rules or presets the ESLint config applies (it is code and is never run), which tool writes the SARIF file or that any linter in the row produces the named report (the flag is matched in the text, the producer is not judged), that the row's command really reaches `aletha ratchet check`, or that the baseline came from a lint run of this tree",
  "  stop-hooks: does not show that anyone uses the harness, that it loads project hooks on a developer's machine (trust prompts, hooks switched off), that the command resolves there, or that a session was ever held by the gate",
  '  gate-workflows: does not show that a ruleset or branch protection requires the check runs (a repository setting, not a file: the criterion\'s word "required" is not proven), that Actions is enabled, or that the workflow ever ran or passed',
  "  enforced-classes: does not show that the named check exists, that it runs, or that it fails on the cited mistake; the prefixes gate:, ci: and hook: are a naming convention and are not compared with .aletha/gate.json, the workflows or the hook files",
];

/** The line under `in force:` when the workflow files stood in for the required checks: `why`. */
const unreadLine = (why) =>
  `unread: the required checks, so they do not count for the level in force: ${why}`;

/**
 * What stands under `reached:` while no policy confirms a level: `proposed` is the reached one, or
 * level 0 when the required checks of level 1 are `unread`.
 */
const unconfirmed = (proposed, day, unread) => [
  "in force: none (no level is confirmed in .aletha/policy.json)",
  ...(unread === null ? [] : [unreadLine(unread)]),
  ...(proposed === null
    ? []
    : [
        `proposed: level ${proposed}; the tech lead confirms it with this key in .aletha/policy.json:`,
        `  "level": { "confirmed": ${proposed}, "confirmedBy": "<login>", "confirmedAt": "${day}" }`,
      ]),
];

/**
 * The whole output for one day of the temp repository. The lines of the three signals that never
 * change and the level lines are written here once; each case gives its window line, the number
 * of met criteria of levels 0, 2 and 3, the lines of the verify and ratchet signals, the four
 * criterion lines that rest on the row, the reached level, why the required checks are unread and
 * the demotion line. No policy confirms a level there.
 */
function report({
  window,
  met,
  verified = SIGNALS.verified,
  evidence,
  share,
  flake = FLAKE_EMPTY,
  ...rest
}) {
  const { revert, reached, demotion = QUIET, empty = true, baseline = SIGNALS.baseline } = rest;
  const level = /^level (\d)/.exec(reached)?.[1] ?? null;
  const { unread = NO_SNAPSHOT } = rest;
  const inForce = unconfirmed(level === null ? null : "0", window.slice(0, 10), unread);
  const guarded = baseline.startsWith("  [met]") ? 3 : 2;
  return [
    window,
    `level 0 Verified: ${met[0]} of 2 criteria met`,
    verified,
    evidence,
    `level 1 Guarded: ${guarded} of 3 criteria met`,
    baseline,
    SIGNALS.hooks,
    byFiles(unread),
    `level 2 Proven: ${met[1]} of 3 criteria met`,
    share,
    SIGNALS.classes,
    flake,
    `level 3 Parallel: ${met[2]} of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents`,
    revert,
    "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
    `reached: ${reached}`,
    ...inForce,
    demotion,
    ...(empty ? [EMPTY_COLUMNS] : []),
    ...LIMITS,
    "",
  ].join("\n");
}

function write(repo, path, content) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * The run record `aletha verify drive counter --record` writes for the fixture skill: the sha256
 * of `app.mjs`, of the driver and of the map without its `status` and `last_verified` lines.
 */
function runRecord(repo) {
  const text = (file) => readFileSync(join(repo, SKILL, file), "utf8");
  const map = text("features/counter.md")
    .split("\n")
    .filter((line) => !/^(status|last_verified):/.test(line))
    .join("\n");
  const files = {
    "app.mjs": sha256(text("app.mjs")),
    "drivers/counter.mjs": sha256(text("drivers/counter.mjs")),
    "features/counter.md": sha256(map),
  };
  const record = {
    schema: 1,
    feature: "counter",
    verdict: "ok",
    date: "2026-11-02",
    aletha: "0.0.0",
    files,
  };
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * A temp repository with a root commit and `feat: a (#1)` on 11-02, which holds a passing bundle
 * and every file the five signals read: the fixture skill with its run record, the baseline, the
 * gate config with a `ratchet check` row, an ESLint config of baseline mode (written here: a
 * fixture may not carry that name), the stop hook of Claude Code, the workflow
 * `aletha gate workflow` prints, and a queue with one enforced class. Returns the directory.
 */
function buildRepo() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  cpSync(join(FIXTURES, "level/repo"), repo, { recursive: true });
  cpSync(join(FIXTURES, "metrics/history/1"), join(repo, ".aletha/evidence/1"), {
    recursive: true,
  });
  write(repo, RECORD, runRecord(repo));
  write(repo, "eslint.config.ratchet.mjs", "export default [];\n");
  const workflow = aletha(["gate", "workflow", "--cli", "npx aletha"], repo);
  if (workflow.code !== 0) throw new DriveFailure(`gate workflow: ${workflow.out}`);
  write(repo, ".github/workflows/aletha.yml", workflow.out);
  commitAt(repo, "feat: a (#1)", "2026-11-02T10:00:00+01:00", {});
  return repo;
}

/** With every signal file committed: level 1 is reached, the sample of 1 change holds level 2. */
function driveSignals(repo) {
  const small = "sample too small: changes 1 (needs >= 20)";
  const out = report({
    window: "2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 1 change",
    met: [2, 1, 0],
    evidence: "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
    share: `${SHARE} ${small}`,
    revert: `  [open] ${REVERT} ${small}`,
    reached: "level 1 Guarded",
  });
  expectExact({
    label:
      "a commit with the files of all five signals: level 1 reached, level 2 open because 1 change is no sample, what the signals do not show under the levels; exit 0",
    args: ["level", ...UNTIL],
    cwd: repo,
    exit: 0,
    out,
  });
  rmSync(join(repo, RECORD));
  write(repo, ".claude/settings.json", "{}\n");
  expectExact({
    label:
      "the same commit while the working directory lost the run record and its stop hook, uncommitted: the same output, the tree is read and not the directory",
    args: ["level", ...UNTIL],
    cwd: repo,
    exit: 0,
    out,
  });
  gitAt(["checkout", "--", ".claude/settings.json"], repo, "2026-11-03T09:00:00Z");
  const first = gitAt(["rev-parse", "HEAD"], repo, "2026-11-03T09:00:00Z");
  commitAt(repo, "chore: drop the run record (#2)", "2026-11-03T09:00:00Z", {});
  const twoSmall = "sample too small: changes 2 (needs >= 20)";
  expectExact({
    label:
      "the commit that removes the run record: verified-features 0 with the map it found, level 0 open, no level reached though level 1 is met",
    args: ["level", ...UNTIL],
    cwd: repo,
    exit: 0,
    out: report({
      window: "2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 2 changes",
      met: [1, 1, 0],
      verified: NO_RECORD,
      evidence: "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
      share: `${SHARE} ${twoSmall}`,
      revert: `  [open] ${REVERT} ${twoSmall}`,
      reached: "none (level 0 is open)",
    }),
  });
  expectExact({
    label: "--ref with the first commit's SHA after that: its tree still holds the record",
    args: ["level", ...UNTIL, "--ref", first],
    cwd: repo,
    exit: 0,
    out,
  });
}

/**
 * 18 more changes on 11-04 and the revert of the last on 11-05: 20 changes, one reverted. The
 * rates now rest on a sample: both are open at 0.0500 and the revert rate triggers the demotion.
 */
function driveSample(repo) {
  let last = "";
  for (let change = 3; change <= 20; change += 1) {
    const file = { [`change-${change}.txt`]: `${change}\n` };
    last = commitAt(repo, `feat: change ${change} (#${change})`, "2026-11-04T09:00:00Z", file);
  }
  gitAt(["revert", "--no-edit", last], repo, "2026-11-05T00:00:00Z");
  const window = "2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 20 changes";
  const evidence = "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)";
  const measured = report({
    window,
    met: [1, 1, 0],
    verified: NO_RECORD,
    evidence,
    share: `${SHARE} evidence_share 0.0500 (needs >= 0.9)`,
    revert: `  [open] ${REVERT} revert_rate 0.0500 (needs <= 0.02)`,
    reached: "none (level 0 is open)",
    demotion: "demotion to level 2: triggered (revert_rate 0.0500 > 0.02; flake_rate not measured)",
  });
  expectExact({
    label:
      "20 changes, one reverted: the rates are judged, the revert rate is open at 0.0500 and triggers the demotion rule",
    args: ["level", ...UNTIL],
    cwd: repo,
    exit: 0,
    out: measured,
  });
  expectExact({
    label: "--min-sample 1 does not lower the table's minimum of 20: the same output",
    args: ["level", ...UNTIL, "--min-sample", "1"],
    cwd: repo,
    exit: 0,
    out: measured,
  });
  const small = "sample too small: changes 20 (needs >= 21)";
  expectExact({
    label: "--min-sample 21 raises it: 20 changes are no sample, the rule does not hold",
    args: ["level", ...UNTIL, "--min-sample", "21"],
    cwd: repo,
    exit: 0,
    out: report({
      window,
      met: [1, 1, 0],
      verified: NO_RECORD,
      evidence,
      share: `${SHARE} ${small}`,
      revert: `  [open] ${REVERT} ${small}`,
      reached: "none (level 0 is open)",
    }),
  });
  const none = "sample too small: changes 0 (needs >= 20)";
  expectExact({
    label: "--window 1 on a day without changes: the count is open at 0, the rates have no sample",
    args: ["level", "--until", "2026-11-08", "--window", "1"],
    cwd: repo,
    exit: 0,
    out: report({
      window: "2026-11-08: 1 day, 2026-11-08 to 2026-11-08, 0 changes",
      met: [0, 1, 0],
      verified: NO_RECORD,
      evidence: "  [open] first PR with evidence merged: evidence_changes 0 (needs >= 1)",
      share: `${SHARE} ${none}`,
      revert: `  [open] ${REVERT} ${none}`,
      reached: "none (level 0 is open)",
    }),
  });
}

/**
 * The flake rate from `fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05): 7
 * counted CI attempts on 11-01 and 11-02, too few for a rate that counts. The 30-day window
 * starts before the snapshot's `since` and has no attempts at all.
 */
function driveGithub(repo) {
  cpSync(join(FIXTURES, "metrics/github/snapshot.json"), join(repo, "github.json"));
  const args = ["level", "--until", "2026-11-02", "--github", "github.json"];
  const small = "sample too small: changes 1 (needs >= 20)";
  const row = {
    met: [1, 1, 0],
    verified: NO_RECORD,
    evidence: "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
    share: `${SHARE} ${small}`,
    revert: `  [open] ${REVERT} ${small}`,
    reached: "none (level 0 is open)",
    unread: "the GitHub snapshot holds no required checks",
  };
  expectExact({
    label:
      "--github --window 2: the snapshot's line first; 7 CI attempts are no sample for the flake rate, as criterion and as trigger",
    args: [...args, "--window", "2"],
    cwd: repo,
    exit: 0,
    out: `${SNAPSHOT_LINE}\n\n${report({
      ...row,
      window: "2026-11-02: 2 days, 2026-11-01 to 2026-11-02, 1 change",
      flake: "  [open] flake rate < 2 %: sample too small: ci_runs 7 (needs >= 20)",
      demotion:
        "demotion to level 2: not triggered (revert_rate sample too small; flake_rate sample too small)",
      empty: false,
    })}`,
  });
  expectExact({
    label:
      "--github with the table's 30-day window, which starts before the snapshot: the flake rate is not measured",
    args,
    cwd: repo,
    exit: 0,
    out: `${SNAPSHOT_LINE}\n\n${report({
      ...row,
      window: "2026-11-02: 30 days, 2026-10-04 to 2026-11-02, 1 change",
    })}`,
  });
}

/**
 * The snapshots `required-*.json` hold what `main` requires: `Delos`, the check of a GitHub App,
 * meets the criterion; none required holds it open beside the workflow file. Then the JSON of the
 * same evaluation, against the text.
 */
function driveRequiredChecks(repo) {
  const run = (name, ...args) => {
    cpSync(join(FIXTURES, `metrics/github/${name}.json`), join(repo, "github.json"));
    const github = ["level", ...UNTIL, "--github", "github.json", ...args];
    const { code, out } = aletha(github, repo);
    if (code !== 0) throw new DriveFailure(`level with ${name}.json: exit ${code}\n${out}`);
    console.log(`$ aletha ${github.join(" ")}   (${name}.json, cwd: temp copy)`);
    return out;
  };
  const cases = [
    [
      "required-delos",
      '  [met] required checks active: gate-workflows 1 (needs >= 1): main requires "Delos" (ruleset), says the GitHub snapshot',
    ],
    [
      "required-none",
      `  [open] required checks active: gate-workflows 0 (needs >= 1): a required status check is missing: no ruleset and no branch protection of main requires one, says the GitHub snapshot; a gate workflow is there: ${WORKFLOW}`,
    ],
  ];
  for (const [name, line] of cases) {
    const text = run(name);
    if (!text.split("\n").includes(line)) {
      throw new DriveFailure(`${name}: expected the line ${JSON.stringify(line)} in\n${text}`);
    }
    if (!text.includes("  gate-workflows: does not show that the checks are still required")) {
      throw new DriveFailure(`${name}: the limit is not the snapshot's:\n${text}`);
    }
    console.log(`${line}\nok\n`);
    const json = JSON.parse(run(name, "--format", "json"));
    const criterion = json.levels[1].criteria.find(({ id }) => id === "required-checks");
    const shown = `  [${criterion.status}] ${criterion.text}: ${criterion.measure.signal} ${criterion.value} (needs ${criterion.measure.op} ${criterion.measure.threshold}): ${criterion.detail}`;
    if (json.schema !== 2 || shown !== line || !text.startsWith(`${json.githubSnapshot}\n`)) {
      throw new DriveFailure(`${name}: the JSON does not say what the text says: ${shown}`);
    }
    console.log(`the JSON (schema 2) holds the same snapshot line, status, value and detail\nok\n`);
  }
}

/**
 * The level in force on a branch from the first commit, where level 1 is reached: a merged
 * confirmation of level 1; one of level 2, which is not covered; an override of level 3 on its
 * last day and on the day after. One uncommitted in the working directory counts for nothing. The
 * snapshot says the checks are required; without it the confirmed level 1 is not in force.
 */
function driveInForce(repo) {
  const root = gitAt(["rev-list", "--max-parents=0", "HEAD"], repo, "2026-11-08T12:00:00Z");
  const first = gitAt(["rev-list", "--reverse", `${root}..HEAD`], repo, "2026-11-08T12:00:00Z");
  gitAt(["switch", "-q", "-c", "levels", first.split("\n")[0]], repo, "2026-11-08T12:00:00Z");
  const file = ".aletha/policy.json";
  const policy = (confirmed, overrides) =>
    `${JSON.stringify(
      {
        schema: 1,
        board: { repo: "acme/widgets" },
        branchPrefix: "work/",
        wip: { maxInProgress: 1 },
        protectedPaths: [".aletha/policy.json"],
        autoMerge: { enabled: false, mode: "native", method: "squash" },
        level: { confirmed, confirmedBy: "alex", confirmedAt: "2026-11-03" },
        overrides,
      },
      null,
      2,
    )}\n`;
  const override = {
    rule: "level:3",
    grantedBy: "root",
    grantedAt: "2026-11-03",
    until: "2026-11-06",
    reason: "launch week",
    see: "docs/launch.md",
  };
  cpSync(join(FIXTURES, "metrics/github/required-delos.json"), join(repo, "github.json"));
  const snapshot = ["--github", "github.json"];
  const expectLines = (label, until, lines, github = snapshot) => {
    const args = ["level", "--ref", "levels", "--until", until, ...github];
    const { code, out } = aletha(args, repo);
    const shown = out
      .split("\n")
      .filter((line) => /^(in force|unread|proposed| {2}"level")/.test(line));
    console.log(`## ${label}\n$ aletha ${args.join(" ")}\n${shown.join("\n")}`);
    if (code !== 0 || shown.join("\n") !== lines.join("\n")) {
      throw new DriveFailure(`expected exit 0 and\n${lines.join("\n")}\ngot exit ${code}\n${out}`);
    }
    const json = JSON.parse(aletha([...args, "--format", "json"], repo).out).inForce;
    const unread = json.requiredChecksUnread;
    const same = unread === null ? !out.includes("\nunread: ") : lines[1] === unreadLine(unread);
    if (lines[0] !== `in force: ${json.level ?? "none"} (${json.why})` || !same) {
      throw new DriveFailure(`the JSON says ${JSON.stringify(json)}`);
    }
    console.log("ok: the JSON holds the same level and reason\n");
  };
  write(repo, file, policy(1, []));
  expectLines(
    "a confirmation that is not merged counts for nothing; the reached level is proposed",
    "2026-11-06",
    unconfirmed("1", "2026-11-06", null),
  );
  commitAt(repo, "chore: confirm level 1 (#30)", "2026-11-03T09:00:00Z", {});
  expectLines("a merged confirmation of the reached level: in force", "2026-11-06", [
    "in force: 1 (confirmed by alex on 2026-11-03)",
  ]);
  expectLines(
    "the same without a snapshot: level 1 is reached by the workflow file, but not in force",
    "2026-11-06",
    [
      "in force: 0 (level 1, confirmed by alex on 2026-11-03, is not covered: level 1 is reached, but only level 0 counts: the required checks are unread)",
      unreadLine(NO_SNAPSHOT),
    ],
    [],
  );
  const uncovered = "level 2, confirmed by alex on 2026-11-03, is not covered: level 1 is reached";
  commitAt(repo, "chore: confirm level 2 (#31)", "2026-11-04T09:00:00Z", {
    [file]: policy(2, [override]),
  });
  expectLines("an override of level 3 on its last day", "2026-11-06", [
    `in force: 3 (override by root until 2026-11-06: launch week; without it 1: ${uncovered})`,
  ]);
  expectLines("the day after, a level confirmed above the reached one", "2026-11-07", [
    `in force: 1 (${uncovered})`,
  ]);
  gitAt(["switch", "-q", "main"], repo, "2026-11-08T12:00:00Z");
}

/** The `ratchet` row of the fixture's gate config with `run` in place of its own. */
function ratchetRow(repo, run) {
  const path = join(repo, ".aletha/gate.json");
  const gate = JSON.parse(readFileSync(path, "utf8"));
  for (const check of gate.checks) if (check.id === "ratchet") check.run = run;
  return `${JSON.stringify(gate, null, 2)}\n`;
}

/**
 * A change on 11-08 whose ratchet row reads only SARIF and whose tree holds no
 * `eslint.config.ratchet.*`: `ratchet-baseline` stays 1. The next change makes the row read only
 * ESLint's report: 0, naming the missing config. The one-day window of 11-08 holds just them.
 */
function driveRatchetInputs(repo) {
  const output = ".aletha/.cache/ruff.sarif";
  const sarif = `{ ruff check --output-format sarif --output-file ${output} . || [ "$?" -eq 1 ]; } && npx aletha ratchet check --sarif ${output} --base refs/remotes/origin/main`;
  rmSync(join(repo, "eslint.config.ratchet.mjs"));
  commitAt(repo, "chore: the ratchet reads ruff's SARIF (#21)", "2026-11-08T09:00:00Z", {
    ".aletha/gate.json": ratchetRow(repo, sarif),
  });
  /** The day of 11-08 with `changes` changes, none with evidence. */
  const day = (changes, baseline) => {
    const small = `sample too small: changes ${changes} (needs >= 20)`;
    return report({
      window: `2026-11-08: 1 day, 2026-11-08 to 2026-11-08, ${changes} change${changes === 1 ? "" : "s"}`,
      met: [0, 1, 0],
      verified: NO_RECORD,
      evidence: "  [open] first PR with evidence merged: evidence_changes 0 (needs >= 1)",
      share: `${SHARE} ${small}`,
      revert: `  [open] ${REVERT} ${small}`,
      reached: "none (level 0 is open)",
      baseline,
    });
  };
  const args = ["level", "--until", "2026-11-08", "--window", "1"];
  expectExact({
    label:
      "a commit whose ratchet row reads only --sarif and whose tree has no eslint.config.ratchet.*: ratchet-baseline 1, naming the check and its input",
    args,
    cwd: repo,
    exit: 0,
    out: day(
      1,
      '  [met] presets in baseline mode: ratchet-baseline 1 (needs >= 1): .aletha/baseline.json is valid, check "ratchet" of .aletha/gate.json runs ratchet check with --sarif',
    ),
  });
  const eslint = "npx aletha ratchet check --eslint-json .aletha/.cache/ratchet-eslint.json";
  commitAt(repo, "chore: the ratchet reads ESLint's report (#22)", "2026-11-08T10:00:00Z", {
    ".aletha/gate.json": ratchetRow(repo, eslint),
  });
  expectExact({
    label:
      "the same row changed to read only --eslint-json, still without the config: ratchet-baseline 0, naming the missing config; level 1 open",
    args,
    cwd: repo,
    exit: 0,
    out: day(
      2,
      '  [open] presets in baseline mode: ratchet-baseline 0 (needs >= 1): check "ratchet" of .aletha/gate.json runs ratchet check with --eslint-json, but there is no eslint.config.ratchet.js, eslint.config.ratchet.mjs, eslint.config.ratchet.cjs in the repository root',
    ),
  });
}

export default function drive() {
  const repo = buildRepo();
  driveSignals(repo);
  driveSample(repo);
  driveGithub(repo);
  driveRequiredChecks(repo);
  driveRatchetInputs(repo);
  driveInForce(repo);
  expectExact({
    label: "an impossible date is refused with the reader's line, naming the option",
    args: ["level", "--until", "2026-02-30"],
    cwd: repo,
    exit: 1,
    out: 'metrics summary: --until must be a real date YYYY-MM-DD from 1970-01-01 on, got "2026-02-30"\n',
  });
  expectExact({
    label: "an unknown --format is a usage error naming the two",
    args: ["level", "--format", "xml"],
    cwd: repo,
    exit: 1,
    out: "error: option '--format <format>' argument 'xml' is invalid. Allowed choices are text, json.\n",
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
