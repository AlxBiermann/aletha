// Driver of features/gate-run.md: `trellis gate run`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  commitChange,
  expectExact,
  expectRun,
  git,
  initGitRepo,
  trellis,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "gate/green.json",
  "gate/red.json",
  "gate/invalid.json",
  "gate/changed.json",
  "gate/slow.json",
  "gate/builtins.json",
  "gate/phases.json",
  "gate/phase-invalid.json",
  "gate/drift.json",
  "gate/fix.json",
  "gate/autofix-use.json",
  "gate/builtins-self-host.json",
  "gate/root-tree/judged-tree.txt",
  "gate/root-tree/.trellis/gate.json",
  "feature-map/repo/.agents/skills/verify-demo/features/greet.md",
  "feature-map/repo/src/greet/index.js",
];

const FIX_REFUSAL = "gate: --fix writes the tree it judges; run it without --root\n";

/** `fix.json`'s `marker` without its file: red, with the fix line pointing at `--fix`. */
const MARKER_RED =
  "✖ marker\n\n✖ marker\n(no output)\nfix: trellis gate run --fix\n\ngate: RED (marker)\n";

/** Asserts whether `fixed.txt`, which `fix.json`'s autofix writes, exists in `dir`. */
function expectFixed(dir, exists) {
  if (existsSync(join(dir, "fixed.txt")) !== exists) {
    throw new DriveFailure(`fixed.txt should ${exists ? "" : "not "}exist`);
  }
  console.log(`fixed.txt ${exists ? "exists" : "is absent"}: ok\n`);
}

/**
 * `--fix` in a copy of the fixtures: without it nothing is repaired; with it the autofix runs
 * before its check; it is refused with `--root` before anything runs; `autofix` on a built-in is
 * refused; an autofix that hangs is killed when the 1-second budget ends and no check runs.
 */
function driveFix() {
  withFixtures(["gate"], (dir) => {
    const fix = ["gate", "run", "--config", "fix.json"];
    const red = { args: fix, cwd: dir, exit: 1, out: MARKER_RED };
    expectExact({ label: "without --fix the autofix does not run", ...red });
    expectFixed(dir, false);
    expectExact({
      label: "--fix with --root is refused before anything runs",
      args: [...fix, "--fix", "--root", "."],
      cwd: dir,
      exit: 1,
      out: FIX_REFUSAL,
    });
    expectFixed(dir, false);
    expectExact({
      label: "--fix runs the autofix before its check, which turns green",
      args: [...fix, "--fix"],
      cwd: dir,
      exit: 0,
      out: "✔ marker\n\ngate: GREEN\n",
    });
    expectFixed(dir, true);
    expectExact({
      label: "--fix with no autofix among the checks says so on stderr; the report is unchanged",
      args: ["gate", "run", "--config", "green.json", "--fix"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\ngate: --fix: no selected check has an autofix command; nothing was repaired\n",
    });
    expectExact({
      label: "autofix on a built-in check is refused at its key path",
      args: ["gate", "run", "--config", "autofix-use.json"],
      cwd: dir,
      exit: 1,
      out: "gate config invalid: autofix-use.json\n  checks.0.autofix: not allowed with use; only a run check has an autofix command\n",
    });
    const hang = { id: "hangs", run: "exit 0", autofix: "sleep 30" };
    writeFileSync(
      join(dir, "hang.json"),
      JSON.stringify({ schema: 1, budgetSeconds: 1, checks: [hang] }),
    );
    expectExact({
      label: "an autofix still running when the 1-second budget ends is killed; no check runs",
      args: ["gate", "run", "--config", "hang.json", "--fix"],
      cwd: dir,
      exit: 1,
      out: [
        "✖ hangs",
        "",
        "✖ hangs",
        "not run: its autofix timed out after the gate's budget of 1 s",
        'fix: make the autofix faster or raise "budgetSeconds" (or pass --budget <s>)',
        "",
        "gate: RED (hangs)",
        "",
      ].join("\n"),
    });
  });
}

const MAP = ".agents/skills/verify-demo/features/greet.md";
const LINT_FIX =
  "fix: repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-trellis/features/README.md";
const DRIFT_FIX =
  "fix: update each named map file, drive the feature again (verify-trellis skill), set last_verified; commit the map with the change";

/** The red report of the single built-in `id`: the standalone command's output, then `fix`. */
function builtinRed(id, standaloneOut, fix) {
  return `✖ ${id}\n\n✖ ${id}\n${standaloneOut.trim()}\n${fix}\n\ngate: RED (${id})\n`;
}

/** Runs a standalone command, prints it, and asserts its exit code; returns its output. */
function standalone(label, args, cwd, exit) {
  const { code, out } = trellis(args, cwd);
  console.log(`## ${label}\n$ trellis ${args.join(" ")}   (cwd: temp copy)\n${out}exit ${code}`);
  if (code !== exit) throw new DriveFailure(`${label}: expected exit ${exit}, got ${code}`);
  console.log("ok\n");
  return out;
}

/**
 * Each built-in next to its standalone command on the same copy of `feature-map/repo` (one map
 * covering `src/greet/**`), green and red: same verdict, and a red report holds exactly what the
 * standalone command printed, then Stage 0's fix.
 */
function driveBuiltinParity() {
  withFixtures(["feature-map/repo", "feature-map/repo"], (lintDir, driftDir) => {
    for (const dir of [lintDir, driftDir]) {
      cpSync(join(FIXTURES, "gate/builtins.json"), join(dir, "builtins.json"));
      cpSync(join(FIXTURES, "gate/drift.json"), join(dir, "drift.json"));
    }
    standalone("map lint alone: green", ["map", "lint"], lintDir, 0);
    const lint = ["gate", "run", "--config", "builtins.json"];
    expectExact({
      label: "trellis/map-lint is green where map lint is",
      args: lint,
      cwd: lintDir,
      exit: 0,
      out: "✔ feature-map\n\ngate: GREEN\n",
    });
    appendFileSync(join(lintDir, MAP), "\nTODO\n");
    const lintRed = standalone("map lint alone: a placeholder", ["map", "lint"], lintDir, 1);
    expectExact({
      label: "trellis/map-lint is red where map lint is, with its output and Stage 0's fix",
      args: lint,
      cwd: lintDir,
      exit: 1,
      out: builtinRed("feature-map", lintRed, LINT_FIX),
    });

    initGitRepo(driftDir);
    git(["update-ref", "refs/remotes/origin/main", "main"], driftDir);
    const alone = ["map", "drift", "--base", "refs/remotes/origin/main"];
    const drift = ["gate", "run", "--config", "drift.json"];
    standalone("map drift alone: green", alone, driftDir, 0);
    expectExact({
      label: "trellis/map-drift is green where map drift is",
      args: drift,
      cwd: driftDir,
      exit: 0,
      out: "✔ map-drift\n\ngate: GREEN\n",
    });
    expectExact({
      label: "--changed runs a built-in in full, never skipped",
      args: [...drift, "--changed"],
      cwd: driftDir,
      exit: 0,
      out: "✔ map-drift\n\ngate: GREEN\n",
    });
    commitChange(driftDir, ["src/greet/index.js"]);
    const driftRed = standalone(
      "map drift alone: covered file without its map",
      alone,
      driftDir,
      1,
    );
    expectExact({
      label: "trellis/map-drift is red where map drift is, base refs/remotes/origin/main",
      args: drift,
      cwd: driftDir,
      exit: 1,
      out: builtinRed("map-drift", driftRed, DRIFT_FIX),
    });
  });
}

/** This repo's files the built-ins corrections, skills and codeowners read. */
const SELF_HOST_FILES = [
  ".agents/skills",
  ".trellis/corrections.jsonl",
  ".trellis/policy.json",
  ".github/CODEOWNERS",
];
const SELF_HOST = ["gate", "run", "--config", "builtins-self-host.json"];
const SELF_HOST_GREEN = "✔ corrections\n✔ skills\n✔ codeowners\n\ngate: GREEN\n";

/** Copies this repo's skills, queue, policy and CODEOWNERS into `dir`. */
function copySelfHost(dir) {
  for (const file of SELF_HOST_FILES) {
    cpSync(join(ROOT, file), join(dir, file), { recursive: true });
  }
}

/** A queue line that is no JSON, a skill named unlike its folder, a hand-edited CODEOWNERS. */
function breakSelfHost(dir) {
  appendFileSync(join(dir, ".trellis/corrections.jsonl"), "not json\n");
  mkdirSync(join(dir, ".agents/skills/bad-skill"));
  writeFileSync(
    join(dir, ".agents/skills/bad-skill/SKILL.md"),
    "---\nname: other-name\ndescription: Checks things. Use when probing.\n---\n\nBody.\n",
  );
  appendFileSync(join(dir, ".github/CODEOWNERS"), "/extra @someone\n");
}

/** `out` trimmed, without the one line matching `pattern` (the command's own count or fix line). */
function withoutOwnLine(out, pattern) {
  const lines = out.trim().split("\n");
  const kept = lines.filter((line) => !pattern.test(line));
  if (kept.length !== lines.length - 1) {
    throw new DriveFailure(`expected one line ${pattern.source} in ${JSON.stringify(out)}`);
  }
  return kept.join("\n");
}

/**
 * The built-ins corrections, skills and codeowners next to their standalone commands on a copy of
 * this repo's files: green; red after breaking all three, each red block holding the command's
 * lines once (without `skills lint`'s count line and `gate codeowners`' own fix line) and its fix;
 * with `--root` the judged tree's files decide, not the caller's.
 */
function driveSelfHostBuiltins() {
  withFixtures(["gate"], (dir) => {
    copySelfHost(dir);
    const commands = [
      ["correct", "check", "--file", ".trellis/corrections.jsonl"],
      ["skills", "lint"],
      ["gate", "codeowners", "--check", ".github/CODEOWNERS"],
    ];
    for (const args of commands) standalone(`${args.join(" ")} alone: green`, args, dir, 0);
    expectExact({
      label: "trellis/corrections, trellis/skills, trellis/codeowners green on this repo's files",
      args: SELF_HOST,
      cwd: dir,
      exit: 0,
      out: SELF_HOST_GREEN,
    });
    const judged = join(dir, "judged");
    copySelfHost(judged);
    breakSelfHost(dir);
    const [corrections, skills, codeowners] = commands.map((args) =>
      standalone(`${args.join(" ")} alone: broken`, args, dir, 1),
    );
    const blocks = [
      ["corrections", corrections.trim(), "line format: see the `correct` skill"],
      [
        "skills",
        withoutOwnLine(skills, /^skills lint: \d+ finding\(s\) in \d+ skill\(s\)$/),
        "correct the SKILL.md frontmatter",
      ],
      [
        "codeowners",
        withoutOwnLine(codeowners, /^ {2}fix: trellis gate codeowners /),
        "trellis gate codeowners --policy .trellis/policy.json > .github/CODEOWNERS",
      ],
    ];
    expectExact({
      label: "all three red: each the command's lines once, then the built-in's fix",
      args: SELF_HOST,
      cwd: dir,
      exit: 1,
      out: [
        "✖ corrections\n✖ skills\n✖ codeowners\n",
        ...blocks.map(([id, lines, fix]) => `✖ ${id}\n${lines}\nfix: ${fix}\n`),
        "gate: RED (corrections, skills, codeowners)\n",
      ].join("\n"),
    });
    expectExact({
      label: "--root judged: the judged tree's clean files decide, not the caller's broken ones",
      args: [...SELF_HOST, "--root", "judged"],
      cwd: dir,
      exit: 0,
      out: SELF_HOST_GREEN,
    });
    breakSelfHost(judged);
    expectRun({
      label: "--root judged: all three red once the judged tree is broken",
      args: [...SELF_HOST, "--root", "judged"],
      cwd: dir,
      exit: 1,
      includes: ["✖ corrections\n✖ skills\n✖ codeowners\n", 'found:    "/extra @someone"'],
    });
  });
}

/** Refusals of the built-in schema, each naming its key path. */
const SCHEMA_CASES = [
  [
    "run and use together",
    { id: "x", run: "true", use: "trellis/map-lint" },
    "checks.0.use: not allowed together with run",
  ],
  [
    "an unknown use",
    { id: "x", use: "trellis/nope" },
    'checks.0.use: unknown built-in check "trellis/nope"; known: trellis/codeowners, trellis/corrections, trellis/map-drift, trellis/map-lint, trellis/skills',
  ],
  [
    "dir on map drift",
    { id: "x", use: "trellis/map-drift", dir: "docs" },
    "checks.0.dir: only with use trellis/map-lint",
  ],
  [
    "files",
    { id: "x", use: "trellis/map-lint", files: ["**/*.md"] },
    "checks.0.files: not allowed with use; a built-in check runs in full under --changed",
  ],
  ...["trellis/corrections", "trellis/skills", "trellis/codeowners"].map((use) => [
    `autofix on ${use}`,
    { id: "x", use, autofix: "true" },
    "checks.0.autofix: not allowed with use; only a run check has an autofix command",
  ]),
];

function driveBuiltinSchema(dir) {
  for (const [what, check, line] of SCHEMA_CASES) {
    writeFileSync(join(dir, "use.json"), JSON.stringify({ schema: 1, checks: [check] }));
    expectExact({
      label: `a built-in check with ${what} is refused`,
      args: ["gate", "run", "--config", "use.json"],
      cwd: dir,
      exit: 1,
      out: `gate config invalid: use.json\n  ${line}\n`,
    });
  }
}

/** `[label, args, exit, out]`: `--phase` on `phases.json` (`reads` static, `executes` exec, `undeclared` none). */
const PHASE_CASES = [
  ["--phase static runs only the static check", ["--phase", "static"], 0, "✔ reads\n"],
  [
    "--phase exec runs the exec check and the one without a phase",
    ["--phase", "exec"],
    0,
    "✔ executes\n✔ undeclared\n",
  ],
  ["without --phase every check runs", [], 0, "✔ reads\n✔ executes\n✔ undeclared\n"],
  [
    "--phase with --only intersects, in file order",
    ["--phase", "exec", "--only", "reads,undeclared"],
    0,
    "✔ undeclared\n",
  ],
  [
    "--phase with --only selecting nothing is refused",
    ["--phase", "static", "--only", "executes,undeclared"],
    1,
    "--phase static with --only selects no check (executes is exec, undeclared is exec)\n",
  ],
  [
    "an unknown phase is refused",
    ["--phase", "later"],
    1,
    'unknown phase "later"; valid: static, exec\n',
  ],
];

/** `--phase` selections and refusals, the schema of `phase`, and a built-in counting as static. */
function drivePhases(dir) {
  for (const [label, flags, exit, out] of PHASE_CASES) {
    expectExact({
      label,
      args: ["gate", "run", "--config", "phases.json", ...flags],
      cwd: dir,
      exit,
      out: exit === 0 ? `${out}\ngate: GREEN\n` : out,
    });
  }
  expectExact({
    label: "a phase on a built-in and an unknown phase value are refused at their key paths",
    args: ["gate", "run", "--config", "phase-invalid.json"],
    cwd: dir,
    exit: 1,
    out: "gate config invalid: phase-invalid.json\n  checks.0.phase: not allowed with use; a built-in is static\n  checks.1.phase: must be one of static, exec\n",
  });
  expectExact({
    label: "a built-in is static: --phase exec on builtins.json selects nothing and is refused",
    args: ["gate", "run", "--config", "builtins.json", "--phase", "exec"],
    cwd: dir,
    exit: 1,
    out: "--phase exec selects no check (feature-map is static)\n",
  });
}

const RED_REPORT = [
  "✔ always-green",
  "✖ always-red",
  "",
  "✖ always-red",
  "red on purpose",
  "fix: make it green",
  "",
  "gate: RED (always-red)",
  "",
].join("\n");
const VALID_IDS = "valid: always-green, always-red";

/** A check running `node -e <script>`; the script holds no `$`, `"` or backtick. */
function nodeCheck(id, script, fix) {
  return { id, run: `node -e ${JSON.stringify(script)}`, ...(fix ? { fix } : {}) };
}

/** A status line's seconds, as `--durations` appends them: `✔ id (1.2 s)`. */
const SECONDS = / \((\d+\.\d) s\)$/;

/**
 * `args` once more with `--durations`: the same exit code, every status line (the lines before the
 * first blank one) ends with its seconds, those of the `zero` ids (skipped or not run) with
 * `(0.0 s)`, and with the seconds taken off the status lines only, the output is `plain`, the
 * report without the flag (so seconds anywhere else fail).
 */
function expectDurations({ label, args, cwd, exit, plain, zero = [] }) {
  const timed = [...args, "--durations"];
  const { code, out } = trellis(timed, cwd);
  console.log(`## ${label}\n$ trellis ${timed.join(" ")}   (cwd: temp copy)\n${out}exit ${code}`);
  const problems = code === exit ? [] : [`expected exit ${exit}, got ${code}`];
  const end = out.indexOf("\n\n");
  const status = out.slice(0, end).split("\n");
  for (const line of status) {
    const seconds = SECONDS.exec(line)?.[1];
    if (seconds === undefined) problems.push(`no seconds on "${line}"`);
    else if (zero.includes(line.split(" ")[1]) && seconds !== "0.0") {
      problems.push(`expected (0.0 s) on "${line}"`);
    }
  }
  const stripped = status.map((line) => line.replace(SECONDS, "")).join("\n") + out.slice(end);
  if (stripped !== plain) {
    problems.push("without the seconds the output differs from the report without --durations");
  }
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
}

/** `slow.json`: `slow` waits 30 s in a 1-second budget, so `after` never starts. */
const SLOW_REPORT = [
  "✖ slow",
  "✖ after",
  "",
  "✖ slow",
  "timed out after the gate's budget of 1 s",
  'fix: make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)',
  "",
  "✖ after",
  "not run: the gate's budget of 1 s was spent",
  "",
  "gate: RED (slow, after)",
  "",
].join("\n");

/** `changed.json` with `--changed`: `docs` prints the files `{files}` became; `code` matches none. */
const CHANGED_REPORT = [
  "✖ docs",
  "– code (no changed files)",
  "",
  "✖ docs",
  "README.md",
  "it's a note.md",
  "",
  "gate: RED (docs)",
  "",
].join("\n");

/**
 * `--changed` in a copy of the fixtures: refused outside a git work tree; then, as a git repo with
 * `refs/remotes/origin/main` at the first commit, a changed `README.md` and an untracked
 * `it's a note.md` reach `docs` while `code` is skipped; a base that does not resolve is refused.
 */
function driveChanged() {
  withFixtures(["gate"], (dir) => {
    const args = ["gate", "run", "--changed", "--config", "changed.json"];
    expectExact({
      label: "--changed outside a git work tree is refused",
      args,
      cwd: dir,
      exit: 1,
      out: "gate: --changed needs a git work tree; the working directory is not in one\n",
    });
    writeFileSync(join(dir, "README.md"), "# probe\n");
    initGitRepo(dir);
    git(["update-ref", "refs/remotes/origin/main", "main"], dir);
    appendFileSync(join(dir, "README.md"), "changed\n");
    writeFileSync(join(dir, "it's a note.md"), "untracked\n");
    expectExact({
      label: "--changed hands only the changed .md files, quoted, to docs and skips code",
      args,
      cwd: dir,
      exit: 1,
      out: CHANGED_REPORT,
    });
    expectDurations({
      label: "--durations with --changed: a skipped check shows (0.0 s)",
      args,
      cwd: dir,
      exit: 1,
      plain: CHANGED_REPORT,
      zero: ["code"],
    });
    expectExact({
      label: "--changed with a base that does not resolve is refused, not run in full",
      args: [...args, "--base", "refs/remotes/origin/nope"],
      cwd: dir,
      exit: 1,
      out: "gate: base refs/remotes/origin/nope does not resolve to a commit; run git fetch or pass --base <ref>\n",
    });
  });
}

/** Checks for the report's edges: cwd, colour, ANSI and CRLF, the 40-line cap, no output, a signal. */
const EDGE_CHECKS = [
  nodeCheck("in-cwd", "require('node:fs').accessSync('green.json')"),
  nodeCheck(
    "colour-off",
    "console.log(process.env.NO_COLOR + process.env.FORCE_COLOR); process.exit(1)",
  ),
  nodeCheck(
    "ansi",
    "process.stdout.write('\\u001b[31mred\\u001b[0m\\r\\n'); console.error('to stderr'); process.exit(1)",
    "strip it",
  ),
  nodeCheck("long", "for (let i = 1; i <= 45; i++) console.log('line ' + i); process.exit(1)"),
  nodeCheck("silent", "process.exit(2)"),
  { id: "killed", run: "echo before; kill -9 $$" },
];

const EDGE_REPORT = [
  "✔ in-cwd",
  "✖ colour-off",
  "✖ ansi",
  "✖ long",
  "✖ silent",
  "✖ killed",
  "",
  "✖ colour-off",
  "10",
  "",
  "✖ ansi",
  "red",
  "to stderr",
  "fix: strip it",
  "",
  "✖ long",
  ...Array.from({ length: 40 }, (_, i) => `line ${i + 1}`),
  "… 5 more lines (run the check alone to see all)",
  "",
  "✖ silent",
  "(no output)",
  "",
  "✖ killed",
  "before",
  "killed by SIGKILL",
  "",
  "gate: RED (colour-off, ansi, long, silent, killed)",
  "",
].join("\n");

/**
 * The judge's config for the `--root` cases: `judged-tree` finds a file only `root-tree/` holds,
 * `variables` that the check runs in `TRELLIS_GATE_ROOT`, which holds that file, while
 * `TRELLIS_GATE_JUDGE` holds this config; `changed` prints the changed `.txt` files.
 */
const ROOT_CHECKS = [
  { id: "judged-tree", run: "test -f judged-tree.txt" },
  {
    id: "variables",
    run: 'test "$(pwd -P)" = "$(cd "$TRELLIS_GATE_ROOT" && pwd -P)" && test -f "$TRELLIS_GATE_ROOT/judged-tree.txt" && test -f "$TRELLIS_GATE_JUDGE/judge.json"',
  },
  { id: "changed", files: ["*.txt"], run: "exit 0", changed: "printf '%s\\n' {files}; exit 1" },
];
const ROOT_GREEN = "✔ judged-tree\n✔ variables\n✔ changed\n\ngate: GREEN\n";

/** `trellis gate run` with `TRELLIS_GATE_ROOT` and `TRELLIS_GATE_JUDGE` already set by its caller. */
function inheritedVariables(dir) {
  const args = ["gate", "run", "--config", "judge.json", "--root", "root-tree"];
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, TRELLIS_GATE_ROOT: "/nowhere", TRELLIS_GATE_JUDGE: "/nowhere" },
  });
  const out = result.stdout + result.stderr;
  console.log("## inherited TRELLIS_GATE_ROOT and TRELLIS_GATE_JUDGE are overridden");
  const shown = `TRELLIS_GATE_ROOT=/nowhere TRELLIS_GATE_JUDGE=/nowhere trellis ${args.join(" ")}`;
  console.log(`$ ${shown}   (cwd: temp copy)`);
  console.log(`${out}exit ${String(result.status)}`);
  if (result.status !== 0 || out !== ROOT_GREEN) {
    throw new DriveFailure("inherited variables: expected the green report and exit 0");
  }
  console.log("ok\n");
}

/** `--changed --root`: git runs in the judged tree; the caller's directory is no git repo. */
function driveRootChanged(dir) {
  const args = ["gate", "run", "--config", "judge.json", "--root", "root-tree", "--changed"];
  expectExact({
    label: "--changed with a root that is no git work tree is refused, naming --root",
    args,
    cwd: dir,
    exit: 1,
    out: "gate: --changed needs a git work tree; --root root-tree is not in one\n",
  });
  const tree = join(dir, "root-tree");
  initGitRepo(tree);
  git(["update-ref", "refs/remotes/origin/main", "main"], tree);
  appendFileSync(join(tree, "judged-tree.txt"), "changed\n");
  expectExact({
    label: "--changed lists the judged tree's changed files while the caller sits elsewhere",
    args,
    cwd: dir,
    exit: 1,
    out: "✔ judged-tree\n✔ variables\n✖ changed\n\n✖ changed\njudged-tree.txt\n\ngate: RED (changed)\n",
  });
}

/** The built-ins read the judged tree: its maps (map lint) and its git history (map drift). */
function driveRootBuiltins(dir) {
  const tree = join(dir, "maps-tree");
  cpSync(join(FIXTURES, "feature-map/repo"), tree, { recursive: true });
  initGitRepo(tree);
  git(["update-ref", "refs/remotes/origin/main", "main"], tree);
  const lint = ["gate", "run", "--config", "builtins.json", "--root", "maps-tree"];
  expectExact({
    label: "trellis/map-lint lints the judged tree's maps",
    args: lint,
    cwd: dir,
    exit: 0,
    out: "✔ feature-map\n\ngate: GREEN\n",
  });
  commitChange(tree, ["src/greet/index.js"]);
  expectRun({
    label: "trellis/map-drift measures the judged tree's history: a covered file changed alone",
    args: ["gate", "run", "--config", "drift.json", "--root", "maps-tree"],
    cwd: dir,
    exit: 1,
    includes: ["✖ map-drift\n", MAP],
  });
  appendFileSync(join(tree, MAP), "\nTODO\n");
  expectRun({
    label: "trellis/map-lint is red on a placeholder in the judged tree's map",
    args: lint,
    cwd: dir,
    exit: 1,
    includes: ["✖ feature-map\n", MAP],
  });
}

/**
 * `--root <dir>`: the checks, `--changed` and the built-ins run in the judged tree, the config
 * comes from the caller's directory only (never the tree's own `.trellis/gate.json`), the two
 * variables name both, and a root that is not a directory is refused.
 */
function driveRoot() {
  withFixtures(["gate"], (dir) => {
    writeFileSync(join(dir, "judge.json"), JSON.stringify({ schema: 1, checks: ROOT_CHECKS }));
    const args = ["gate", "run", "--config", "judge.json"];
    expectExact({
      label: "--root: checks run in the judged tree, with the caller's config and both variables",
      args: [...args, "--root", "root-tree"],
      cwd: dir,
      exit: 0,
      out: ROOT_GREEN,
    });
    expectExact({
      label: "without --root the same checks run in the caller's directory",
      args: [...args, "--only", "judged-tree,variables"],
      cwd: dir,
      exit: 1,
      out: "✖ judged-tree\n✖ variables\n\n✖ judged-tree\n(no output)\n\n✖ variables\n(no output)\n\ngate: RED (judged-tree, variables)\n",
    });
    inheritedVariables(dir);
    expectExact({
      label: "--only and --phase select from the caller's config, as without --root",
      args: [...args, "--root", "root-tree", "--phase", "exec", "--only", "judged-tree"],
      cwd: dir,
      exit: 0,
      out: "✔ judged-tree\n\ngate: GREEN\n",
    });
    expectDurations({
      label: "--durations with --root, --phase and --only",
      args: [...args, "--root", "root-tree", "--phase", "exec", "--only", "judged-tree"],
      cwd: dir,
      exit: 0,
      plain: "✔ judged-tree\n\ngate: GREEN\n",
    });
    expectExact({
      label: "the judged tree's own .trellis/gate.json is never read",
      args: ["gate", "run", "--root", "root-tree"],
      cwd: dir,
      exit: 1,
      out: "gate: no config at .trellis/gate.json; create it or pass --config\n",
    });
    for (const root of ["no-such-tree", "judge.json"]) {
      expectExact({
        label: `--root ${root} is refused before any check runs`,
        args: [...args, "--root", root],
        cwd: dir,
        exit: 1,
        out: `gate: --root ${root} is not a directory\n`,
      });
    }
    driveRootChanged(dir);
    driveRootBuiltins(dir);
  });
}

export default function drive() {
  withFixtures(["gate"], (dir) => {
    expectExact({
      label: "a green config prints the green report",
      args: ["gate", "run", "--config", "green.json"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectExact({
      label: "a red check prints its output and fix in Stage 0's layout",
      args: ["gate", "run", "--config", "red.json"],
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    expectDurations({
      label: "--durations: each check's line ends with its seconds; the rest is unchanged",
      args: ["gate", "run", "--config", "green.json"],
      cwd: dir,
      exit: 0,
      plain: "✔ always-green\n\ngate: GREEN\n",
    });
    expectDurations({
      label: "--durations on a red gate: same exit code, details and last line",
      args: ["gate", "run", "--config", "red.json"],
      cwd: dir,
      exit: 1,
      plain: RED_REPORT,
    });
    expectRun({
      label: "an invalid config is refused with its key path",
      args: ["gate", "run", "--config", "invalid.json"],
      cwd: dir,
      exit: 1,
      includes: ["gate config invalid: invalid.json\n", "  checks.1.run: "],
    });
    expectExact({
      label: "without .trellis/gate.json and --config the gate refuses",
      args: ["gate", "run"],
      cwd: dir,
      exit: 1,
      out: "gate: no config at .trellis/gate.json; create it or pass --config\n",
    });
    mkdirSync(join(dir, ".trellis"));
    cpSync(join(dir, "red.json"), join(dir, ".trellis/gate.json"));
    expectExact({
      label: "the default config is .trellis/gate.json; --only runs the named checks",
      args: ["gate", "run", "--only", "always-green"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectExact({
      label: "--only in another order keeps the file order",
      args: ["gate", "run", "--only", "always-red,always-green"],
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    expectExact({
      label: "an unknown --only id is refused",
      args: ["gate", "run", "--only", "nope"],
      cwd: dir,
      exit: 1,
      out: `unknown check id(s): nope; ${VALID_IDS}\n`,
    });
    expectExact({
      label: "an empty --only list is refused",
      args: ["gate", "run", "--only", ","],
      cwd: dir,
      exit: 1,
      out: `unknown check id(s): (none given); ${VALID_IDS}\n`,
    });
    writeFileSync(join(dir, "edges.json"), JSON.stringify({ schema: 1, checks: EDGE_CHECKS }));
    expectExact({
      label:
        "every check runs in the cwd with colour off; output is cleaned, capped, and explained",
      args: ["gate", "run", "--config", "edges.json"],
      cwd: dir,
      exit: 1,
      out: EDGE_REPORT,
    });
    expectExact({
      label: "a check still running when the 1-second budget ends is killed; the rest is not run",
      args: ["gate", "run", "--config", "slow.json"],
      cwd: dir,
      exit: 1,
      out: SLOW_REPORT,
    });
    expectDurations({
      label: "--durations on a timed-out check and one not run, which shows (0.0 s)",
      args: ["gate", "run", "--config", "slow.json"],
      cwd: dir,
      exit: 1,
      plain: SLOW_REPORT,
      zero: ["after"],
    });
    driveBuiltinSchema(dir);
    drivePhases(dir);
  });
  driveChanged();
  driveRoot();
  driveBuiltinParity();
  driveSelfHostBuiltins();
  driveFix();
}
