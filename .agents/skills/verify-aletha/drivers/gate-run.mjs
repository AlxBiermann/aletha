// Driver of features/gate-run.md: `aletha gate run`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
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
  initRepo,
  aletha,
  makeTempDir,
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
  "gate/groups.json",
  "gate/group-invalid.json",
  "gate/drift.json",
  "gate/fix.json",
  "gate/autofix-use.json",
  "gate/builtins-self-host.json",
  "gate/root-tree/judged-tree.txt",
  "gate/root-tree/.aletha/gate.json",
  "gate/edited/gate.json",
  "gate/edited/README.md",
  "gate/edited/src/clean.txt",
  "gate/edited/src/todo.txt",
  "gate/edited/src/-dash todo.txt",
  "gate/record/.aletha/policy.json",
  "feature-map/repo/.agents/skills/verify-demo/features/greet.md",
  "feature-map/repo/src/greet/index.js",
  "policy/valid/.aletha/policy.json",
];

const FIX_REFUSAL = "gate: --fix writes the tree it judges; run it without --root\n";

/** `fix.json`'s `marker` without its file: red, with the fix line pointing at `--fix`. */
const MARKER_RED =
  "✖ marker\n\n✖ marker\n(no output)\nfix: aletha gate run --fix\n\ngate: RED (marker)\n";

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
  "fix: repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-aletha/features/README.md";
const DRIFT_FIX =
  "fix: update each named map file, drive the feature again (verify-aletha skill), set last_verified; commit the map with the change";

/** The red report of the single built-in `id`: the standalone command's output, then `fix`. */
function builtinRed(id, standaloneOut, fix) {
  return `✖ ${id}\n\n✖ ${id}\n${standaloneOut.trim()}\n${fix}\n\ngate: RED (${id})\n`;
}

/** Runs a standalone command, prints it, and asserts its exit code; returns its output. */
function standalone(label, args, cwd, exit) {
  const { code, out } = aletha(args, cwd);
  console.log(`## ${label}\n$ aletha ${args.join(" ")}   (cwd: temp copy)\n${out}exit ${code}`);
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
      label: "aletha/map-lint is green where map lint is",
      args: lint,
      cwd: lintDir,
      exit: 0,
      out: "✔ feature-map\n\ngate: GREEN\n",
    });
    appendFileSync(join(lintDir, MAP), "\nTODO\n");
    const lintRed = standalone("map lint alone: a placeholder", ["map", "lint"], lintDir, 1);
    expectExact({
      label: "aletha/map-lint is red where map lint is, with its output and Stage 0's fix",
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
      label: "aletha/map-drift is green where map drift is",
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
      label: "aletha/map-drift is red where map drift is, base refs/remotes/origin/main",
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
  ".aletha/corrections.jsonl",
  ".aletha/policy.json",
  ".github/CODEOWNERS",
];
const SELF_HOST = ["gate", "run", "--config", "builtins-self-host.json"];
const SELF_HOST_GREEN = "✔ corrections\n✔ skills\n✔ codeowners\n\ngate: GREEN\n";

/**
 * Copies this repo's skills, queue, policy and CODEOWNERS into `dir` and makes it a git work
 * tree: `gate codeowners --check` lists the tree's files with git.
 */
function copySelfHost(dir) {
  for (const file of SELF_HOST_FILES) {
    cpSync(join(ROOT, file), join(dir, file), { recursive: true });
  }
  git(["init", "-q"], dir);
}

/** A queue line that is no JSON, a skill named unlike its folder, a hand-edited CODEOWNERS. */
function breakSelfHost(dir) {
  appendFileSync(join(dir, ".aletha/corrections.jsonl"), "not json\n");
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
      ["correct", "check", "--file", ".aletha/corrections.jsonl"],
      ["skills", "lint"],
      ["gate", "codeowners", "--check", ".github/CODEOWNERS"],
    ];
    for (const args of commands) standalone(`${args.join(" ")} alone: green`, args, dir, 0);
    expectExact({
      label: "aletha/corrections, aletha/skills, aletha/codeowners green on this repo's files",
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
        withoutOwnLine(codeowners, /^ {2}fix: aletha gate codeowners /),
        "aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS",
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
    { id: "x", run: "true", use: "aletha/map-lint" },
    "checks.0.use: not allowed together with run",
  ],
  [
    "an unknown use",
    { id: "x", use: "aletha/nope" },
    'checks.0.use: unknown built-in check "aletha/nope"; known: aletha/codeowners, aletha/corrections, aletha/delos-receipt, aletha/evidence, aletha/map-drift, aletha/map-lint, aletha/review, aletha/rule-table, aletha/skills',
  ],
  [
    "dir on map drift",
    { id: "x", use: "aletha/map-drift", dir: "docs" },
    "checks.0.dir: only with use aletha/map-lint",
  ],
  [
    "files",
    { id: "x", use: "aletha/map-lint", files: ["**/*.md"] },
    "checks.0.files: not allowed with use; a built-in check runs in full under --changed",
  ],
  ...["aletha/corrections", "aletha/skills", "aletha/codeowners"].map((use) => [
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
  const { code, out } = aletha(timed, cwd);
  console.log(`## ${label}\n$ aletha ${timed.join(" ")}   (cwd: temp copy)\n${out}exit ${code}`);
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

/**
 * `--edited` in a copy of `fixtures/gate/edited/`: only the rows with `edit` run (`full` has
 * none), `no-todo` over the edited files under `src/`, `count` over every edited file; a clean
 * file is green, a path outside the tree and a directory are dropped, `--changed` is refused.
 */
function driveEdited() {
  withFixtures(["gate"], (dir) => {
    const cwd = join(dir, "edited");
    const config = ["--config", "gate.json"];
    expectExact({
      label: "gate run --edited: a clean file passes the row with edit",
      args: ["gate", "run", "--edited", "src/clean.txt", "--only", "no-todo", ...config],
      cwd,
      exit: 0,
      out: "✔ no-todo\n\ngate: GREEN\n",
    });
    expectExact({
      label:
        "gate run --edited: files that fail the row, sorted; README.md outside its globs, a path outside the tree and a directory dropped",
      args: [
        "gate",
        "run",
        "--edited",
        "src/todo.txt",
        "src/-dash todo.txt",
        "README.md",
        "../green.json",
        "src",
        ...config,
      ],
      cwd,
      exit: 1,
      out: [
        "✖ no-todo",
        "✖ count",
        "",
        "✖ no-todo",
        "src/-dash todo.txt: a TODO",
        "src/todo.txt: a TODO",
        "fix: resolve the TODO or file it as a ticket",
        "",
        "✖ count",
        "3 file(s)",
        "",
        "gate: RED (no-todo, count)",
        "",
      ].join("\n"),
    });
    expectExact({
      label: "gate run --edited: a row whose globs match no edited file is skipped",
      args: ["gate", "run", "--edited", "README.md", "--only", "no-todo", ...config],
      cwd,
      exit: 0,
      out: "– no-todo (no edited files)\n\ngate: GREEN\n",
    });
    expectExact({
      label: "gate run --edited with no selected row that has edit is refused",
      args: ["gate", "run", "--edited", "src/todo.txt", "--only", "full", ...config],
      cwd,
      exit: 1,
      out: "gate: --edited: no selected check has an edit command (full)\n",
    });
    expectExact({
      label: "gate run --edited with --changed is refused",
      args: ["gate", "run", "--edited", "README.md", "--changed", ...config],
      cwd,
      exit: 1,
      out: "gate: --edited and --changed exclude each other; --edited runs the edit command of each row over the edited files\n",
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
 * `variables` that the check runs in `ALETHA_GATE_ROOT`, which holds that file, while
 * `ALETHA_GATE_JUDGE` holds this config; `changed` prints the changed `.txt` files.
 */
const ROOT_CHECKS = [
  { id: "judged-tree", run: "test -f judged-tree.txt" },
  {
    id: "variables",
    run: 'test "$(pwd -P)" = "$(cd "$ALETHA_GATE_ROOT" && pwd -P)" && test -f "$ALETHA_GATE_ROOT/judged-tree.txt" && test -f "$ALETHA_GATE_JUDGE/judge.json"',
  },
  { id: "changed", files: ["*.txt"], run: "exit 0", changed: "printf '%s\\n' {files}; exit 1" },
];
const ROOT_GREEN = "✔ judged-tree\n✔ variables\n✔ changed\n\ngate: GREEN\n";

/** `aletha gate run` with `ALETHA_GATE_ROOT` and `ALETHA_GATE_JUDGE` already set by its caller. */
function inheritedVariables(dir) {
  const args = ["gate", "run", "--config", "judge.json", "--root", "root-tree"];
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, ALETHA_GATE_ROOT: "/nowhere", ALETHA_GATE_JUDGE: "/nowhere" },
  });
  const out = result.stdout + result.stderr;
  console.log("## inherited ALETHA_GATE_ROOT and ALETHA_GATE_JUDGE are overridden");
  const shown = `ALETHA_GATE_ROOT=/nowhere ALETHA_GATE_JUDGE=/nowhere aletha ${args.join(" ")}`;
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
    label: "aletha/map-lint lints the judged tree's maps",
    args: lint,
    cwd: dir,
    exit: 0,
    out: "✔ feature-map\n\ngate: GREEN\n",
  });
  commitChange(tree, ["src/greet/index.js"]);
  expectRun({
    label: "aletha/map-drift measures the judged tree's history: a covered file changed alone",
    args: ["gate", "run", "--config", "drift.json", "--root", "maps-tree"],
    cwd: dir,
    exit: 1,
    includes: ["✖ map-drift\n", MAP],
  });
  appendFileSync(join(tree, MAP), "\nTODO\n");
  expectRun({
    label: "aletha/map-lint is red on a placeholder in the judged tree's map",
    args: lint,
    cwd: dir,
    exit: 1,
    includes: ["✖ feature-map\n", MAP],
  });
}

/**
 * `--root <dir>`: the checks, `--changed` and the built-ins run in the judged tree, the config
 * comes from the caller's directory only (never the tree's own `.aletha/gate.json`), the two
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
      label: "the judged tree's own .aletha/gate.json is never read",
      args: ["gate", "run", "--root", "root-tree"],
      cwd: dir,
      exit: 1,
      out: "gate: no config at .aletha/gate.json; create it or pass --config\n",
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

const GROUPS_REPORT = [
  "✔ format",
  "✔ lint",
  "✔ ratchet",
  "✖ proofs",
  "",
  "✖ proofs",
  "P1: stale",
  "fix: run the proofs again",
  "",
  "gate: RED (proofs)",
  "",
].join("\n");
const GROUP_INVALID = [
  "gate config invalid: group-invalid.json",
  "  checks.0.group: must be one of guardrails, evidence, feature-map",
  "  checks.1.group: only on a static check; the job that publishes the groups never runs the judged tree's code",
  "",
].join("\n");

/** `HEAD` of the git work tree `dir`, or null when it has none. */
function headOf(dir) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Reads the results file `file` in `dir` and asserts what it says: the judged commit (`HEAD` of
 * `dir` or none), the config path, the verdict, each check's status and group, and each group's
 * conclusion with its missing checks. The commit itself is not printed: it differs per run.
 */
function expectResults(label, dir, file, expected) {
  const result = JSON.parse(readFileSync(join(dir, file), "utf8"));
  const head = headOf(dir);
  const seen = {
    head: result.head === null ? "none" : result.head === head ? "HEAD" : "another commit",
    config: result.config.path,
    green: result.green,
    checks: result.checks.map(({ id, status, group = "no group" }) => `${id}: ${status}, ${group}`),
    groups: result.groups.map(
      ({ name, conclusion, checks, missing }) =>
        `${name}: ${conclusion}; checks [${checks.join(", ")}]; missing [${missing.join(", ")}]`,
    ),
  };
  console.log(`## ${label}`);
  console.log(`${file}:`);
  console.log(JSON.stringify(seen, null, 2));
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new DriveFailure(`${label}: expected ${JSON.stringify(expected)}`);
  }
  console.log("ok\n");
}

function expectNoFile(label, dir, file) {
  if (existsSync(join(dir, file))) throw new DriveFailure(`${label}: ${file} exists`);
  console.log(`## ${label}\n${file}: no such file\nok\n`);
}

const GROUPS_CHECKS = [
  "format: pass, no group",
  "lint: pass, guardrails",
  "ratchet: pass, guardrails",
  "proofs: fail, evidence",
];

/** The refusals around `--results`: an invalid config with an older file, a missing directory. */
function driveResultsRefused(dir) {
  writeFileSync(join(dir, "result.json"), "stale\n");
  expectExact({
    label: "an unknown group and a group on an exec check are refused at their key paths",
    args: ["gate", "run", "--config", "group-invalid.json", "--results", "result.json"],
    cwd: dir,
    exit: 1,
    out: GROUP_INVALID,
  });
  expectNoFile("a refused run leaves no results file, also not the older one", dir, "result.json");
  expectExact({
    label: "--results into a directory that does not exist is refused before a check runs",
    args: ["gate", "run", "--config", "groups.json", "--results", "out/result.json"],
    cwd: dir,
    exit: 1,
    out: "gate: --results out/result.json: its directory does not exist\n",
  });
}

/** `group` keys and `--results`: the same report and exit code, plus the file with the groups. */
function driveResults() {
  withFixtures(["gate"], (dir) => {
    const args = ["gate", "run", "--config", "groups.json"];
    expectExact({
      label: "a config with groups, without --results: the report as ever",
      args,
      cwd: dir,
      exit: 1,
      out: GROUPS_REPORT,
    });
    expectNoFile("without --results no file is written", dir, "result.json");
    expectExact({
      label: "--results on a red gate: the same report and exit code",
      args: [...args, "--results", "result.json"],
      cwd: dir,
      exit: 1,
      out: GROUPS_REPORT,
    });
    expectResults(
      "one green, one red and one empty group; no commit outside git",
      dir,
      "result.json",
      {
        head: "none",
        config: "groups.json",
        green: false,
        checks: GROUPS_CHECKS,
        groups: [
          "aletha/guardrails: success; checks [lint, ratchet]; missing []",
          "aletha/evidence: failure; checks [proofs]; missing []",
          "aletha/feature-map: failure; checks []; missing []",
        ],
      },
    );
    expectExact({
      label: "--results with --only: the gate is green",
      args: [...args, "--only", "lint", "--results", "result.json"],
      cwd: dir,
      exit: 0,
      out: "✔ lint\n\ngate: GREEN\n",
    });
    expectResults("a check the run did not select makes its group red", dir, "result.json", {
      head: "none",
      config: "groups.json",
      green: true,
      checks: ["lint: pass, guardrails"],
      groups: [
        "aletha/guardrails: failure; checks [lint, ratchet]; missing [ratchet]",
        "aletha/evidence: failure; checks [proofs]; missing [proofs]",
        "aletha/feature-map: failure; checks []; missing []",
      ],
    });
    driveResultsRefused(dir);
    expectExact({
      label: "--results on the red report of red.json: the same report and exit code",
      args: ["gate", "run", "--config", "red.json", "--results", "result.json"],
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    initGitRepo(dir);
    expectExact({
      label: "--results in a git repository",
      args: ["gate", "run", "--config", "green.json", "--results", "result.json"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectResults(
      "the file names the commit that was judged; no group has a check",
      dir,
      "result.json",
      {
        head: "HEAD",
        config: "green.json",
        green: true,
        checks: ["always-green: pass, no group"],
        groups: [
          "aletha/guardrails: failure; checks []; missing []",
          "aletha/evidence: failure; checks []; missing []",
          "aletha/feature-map: failure; checks []; missing []",
        ],
      },
    );
  });
}

/** The rounds file of issue 7 in the bundle of the judged tree `record/` (#866). */
const ROUNDS = "record/.aletha/evidence/7/rounds.jsonl";

/** Prints the rounds file and asserts its lines, each as `<source> [<red ids>]`. */
function expectRounds(label, dir, expected) {
  const text = readFileSync(join(dir, ROUNDS), "utf8");
  console.log(`## ${label}\n$ cat ${ROUNDS}\n${text}`);
  const lines = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const { source, red } = JSON.parse(line);
      return `${source} [${red.join(",")}]`;
    });
  if (JSON.stringify(lines) !== JSON.stringify(expected)) {
    throw new DriveFailure(`${ROUNDS}: expected ${expected.join("; ")}`);
  }
  console.log("ok\n");
}

/** A red run of `red.json` with `--record pre-push` under `--root record` from `dir`. */
const RECORD_RED = [
  "gate",
  "run",
  "--config",
  "red.json",
  "--root",
  "record",
  "--record",
  "pre-push",
];

/** The refusals of `--record`, each with the red config under `--root record`: nothing written. */
function driveRecordRefused(dir, tree) {
  expectExact({
    label: "--record takes only pre-push",
    args: ["gate", "run", "--config", "red.json", "--root", "record", "--record", "later"],
    cwd: dir,
    exit: 1,
    out: 'gate: unknown --record "later"; valid: pre-push\n',
  });
  for (const flag of [["--fix"], ["--edited", "../red.json"]]) {
    expectExact({
      label: `--record with ${flag[0]} is refused: such a run is no push`,
      args: ["gate", "run", "--config", "../red.json", "--record", "pre-push", ...flag],
      cwd: tree,
      exit: 1,
      out: `gate: --record and ${flag[0]} exclude each other; such a run is no push\n`,
    });
  }
}

/**
 * Runs `aletha <args>` in `cwd`, prints the transcript, and asserts exit 1 and an output of
 * exactly the red report and one line `gate: rounds not recorded: <note>…`.
 */
function expectNote({ label, args, cwd, note }) {
  const { code, out } = aletha(args, cwd);
  console.log(`## ${label}\n$ aletha ${args.join(" ")}   (cwd: temp copy)\n${out}exit ${code}`);
  const tail = out.startsWith(RED_REPORT) ? out.slice(RED_REPORT.length) : null;
  const prefix = `gate: rounds not recorded: ${note}`;
  const one = tail !== null && tail.startsWith(prefix) && /^[^\n]+\n$/.test(tail);
  if (code !== 1 || !one) {
    throw new DriveFailure(`${label}: expected exit 1, the red report and one "${prefix}…" line`);
  }
  console.log("ok\n");
}

/** Red runs on `main`, on a detached HEAD, with an invalid policy and an unwritable bundle. */
function driveRecordNone(dir, tree) {
  git(["switch", "-q", "main"], tree);
  expectExact({
    label: "a red run on main records nothing",
    args: RECORD_RED,
    cwd: dir,
    exit: 1,
    out: RED_REPORT,
  });
  git(["switch", "-q", "--detach", "bot/7-probe"], tree);
  expectExact({
    label: "a red run on a detached HEAD records nothing",
    args: RECORD_RED,
    cwd: dir,
    exit: 1,
    out: RED_REPORT,
  });
  git(["switch", "-q", "bot/7-probe"], tree);
  writeFileSync(join(tree, ".aletha/policy.json"), "{}\n");
  expectNote({
    label: "an invalid policy: nothing recorded, one stderr line, the report and exit code stay",
    args: RECORD_RED,
    cwd: dir,
    note: ".aletha/policy.json cannot be used: ",
  });
  git(["checkout", "-q", "--", ".aletha/policy.json"], tree);
  git(["switch", "-q", "-c", "bot/8-unwritable"], tree);
  writeFileSync(join(tree, ".aletha/evidence/8"), "a file where the bundle goes\n");
  expectNote({
    label: "a bundle that cannot be written: nothing recorded, one stderr line",
    args: RECORD_RED,
    cwd: dir,
    note: "",
  });
  git(["switch", "-q", "bot/7-probe"], tree);
}

/**
 * `--record pre-push` (#866), in a copy of `fixtures/gate/` whose `record/` (policy prefix
 * `bot/`) is a git repo on ticket branch `bot/7-probe`: a red run under `--root record` prints
 * the red report as ever and appends its line; a green run, the refusals, a run on `main` or a
 * detached HEAD, an invalid policy and an unwritable bundle append none. In the copy itself, no
 * git repo: without a policy, and with one but no git, the run says so in one stderr line.
 */
function driveRecord() {
  withFixtures(["gate"], (dir) => {
    const tree = join(dir, "record");
    initRepo(tree, []);
    git(["add", "-A"], tree);
    git(["commit", "-q", "-m", "base"], tree);
    git(["switch", "-q", "-c", "bot/7-probe"], tree);
    expectExact({
      label: "--record pre-push on a red run in a ticket branch: the report as ever",
      args: RECORD_RED,
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    expectExact({
      label: "--record pre-push on a green run",
      args: ["gate", "run", "--config", "green.json", "--root", "record", "--record", "pre-push"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectRounds(
      "the red run is a line of the judged tree's rounds.jsonl; the green one is none",
      dir,
      ["pre-push [always-red]"],
    );
    driveRecordRefused(dir, tree);
    driveRecordNone(dir, tree);
    expectRounds("the refused and unrecorded runs added nothing", dir, ["pre-push [always-red]"]);
    const plain = ["gate", "run", "--config", "red.json", "--record", "pre-push"];
    expectExact({
      label: "without a policy nothing is recorded; the report and exit code stay",
      args: plain,
      cwd: dir,
      exit: 1,
      out: `${RED_REPORT}gate: rounds not recorded: .aletha/policy.json is missing\n`,
    });
    cpSync(join(tree, ".aletha"), join(dir, ".aletha"), { recursive: true });
    expectNote({
      label: "with a policy outside a git work tree: git fails, nothing is recorded",
      args: plain,
      cwd: dir,
      note: "`git symbolic-ref HEAD` failed: ",
    });
  });
}

/** The local mode built-ins: they read the local folder's queue, skills and feature maps. */
const LOCAL_BUILTINS = [
  { id: "corrections", use: "aletha/corrections" },
  { id: "skills", use: "aletha/skills" },
  { id: "feature-map", use: "aletha/map-lint" },
];

/** A check that shows where it ran and what the gate told it, then fails so the report shows it. */
const LOCAL_WHERE = {
  id: "where",
  run: 'printf "cwd=%s judge=%s root=%s\\n" "$PWD" "$ALETHA_GATE_JUDGE" "$ALETHA_GATE_ROOT"; exit 1',
};

/** Runs `aletha <args>` in `cwd` with `ALETHA_HOME=home`, prints it, asserts exit and output. */
function expectLocal({ label, args, cwd, home, exit, out: expected }) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  console.log(`## ${label}`);
  console.log(`$ ALETHA_HOME=${home} aletha ${args.join(" ")}  (cwd: ${cwd})`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  console.log("ok\n");
  return out;
}

/** The repository's `git status --porcelain`; a non-empty one fails the drive. */
function expectCleanTree(tree) {
  const result = spawnSync("git", ["status", "--porcelain"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0 || result.stdout !== "") {
    throw new DriveFailure(
      `git status --porcelain is not empty in the work tree: ${result.stdout}`,
    );
  }
  console.log("git status --porcelain of the work tree: empty: ok\n");
}

/**
 * Local mode on a temp repository without Aletha files (the sources of `feature-map/repo`) and
 * its local folder under a temp `ALETHA_HOME`, made by hand (no `init --local` yet): `gate run`
 * from a subfolder runs the local folder's config in the work tree's top level with both gate
 * variables; the three built-ins are green on the local folder's files and red on a refused queue
 * line there, the report naming that file; the work tree stays clean.
 */
function driveLocal() {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "feature-map/repo/src"), join(tree, "src"), { recursive: true });
  initRepo(tree, []);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  const maps = ".agents/skills/verify-demo/features";
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  cpSync(join(FIXTURES, "policy/valid/.aletha/policy.json"), join(folder, ".aletha/policy.json"));
  writeFileSync(join(folder, ".aletha/corrections.jsonl"), "");
  cpSync(join(FIXTURES, "feature-map/repo", maps), join(folder, maps), { recursive: true });
  writeFileSync(
    join(folder, ".agents/skills/verify-demo/SKILL.md"),
    "---\nname: verify-demo\ndescription: Drives the demo. Use when verifying it.\n---\n\n# Demo\n",
  );
  const top = realpathSync(tree);
  const config = (checks) =>
    writeFileSync(join(folder, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));

  config([LOCAL_WHERE]);
  expectLocal({
    label: "local mode: from a subfolder the local folder's row runs in the work tree's top level",
    args: ["gate", "run"],
    cwd: join(tree, "src/greet"),
    home,
    exit: 1,
    out: `✖ where\n\n✖ where\ncwd=${top} judge=${folder} root=${top}\n\ngate: RED (where)\n`,
  });
  config(LOCAL_BUILTINS);
  expectLocal({
    label: "local mode: corrections, skills and feature-map are green on the local folder's files",
    args: ["gate", "run"],
    cwd: join(tree, "src"),
    home,
    exit: 0,
    out: "✔ corrections\n✔ skills\n✔ feature-map\n\ngate: GREEN\n",
  });
  appendFileSync(join(folder, ".aletha/corrections.jsonl"), "not json\n");
  const queue = join(folder, ".aletha/corrections.jsonl");
  const refused = spawnSync(process.execPath, [BIN, "correct", "check", "--file", queue], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (refused.status !== 1 || !refused.stderr.startsWith(`${queue}:1: `)) {
    throw new DriveFailure(`correct check --file ${queue}: expected exit 1 naming the file`);
  }
  expectLocal({
    label: "local mode: a refused line in the local folder's queue turns corrections red",
    args: ["gate", "run"],
    cwd: tree,
    home,
    exit: 1,
    out: [
      "✖ corrections\n✔ skills\n✔ feature-map\n",
      `✖ corrections\n${refused.stderr.trim()}\nfix: line format: see the \`correct\` skill\n`,
      "gate: RED (corrections)\n",
    ].join("\n"),
  });
  expectCleanTree(tree);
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
      label: "without .aletha/gate.json and --config the gate refuses",
      args: ["gate", "run"],
      cwd: dir,
      exit: 1,
      out: "gate: no config at .aletha/gate.json; create it or pass --config\n",
    });
    mkdirSync(join(dir, ".aletha"));
    cpSync(join(dir, "red.json"), join(dir, ".aletha/gate.json"));
    expectExact({
      label: "the default config is .aletha/gate.json; --only runs the named checks",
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
  driveEdited();
  driveRoot();
  driveBuiltinParity();
  driveSelfHostBuiltins();
  driveFix();
  driveResults();
  driveRecord();
  driveLocal();
}
