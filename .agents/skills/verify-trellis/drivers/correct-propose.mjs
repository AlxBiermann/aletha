// Driver of features/correct-propose.md: `trellis correct propose <file>`. Contract: ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  OWNER_MARKER,
  commitAt,
  copyFixture,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "corrections/proposals/repo/.trellis/corrections.jsonl",
  "corrections/proposals/repo/checks/evidence.mjs",
];

const PR = "https://github.com/acme/widgets/pull";
const ISSUE = "https://github.com/acme/widgets/issues";
const QUEUE = ".trellis/corrections.jsonl";
const CHECK = "checks/evidence.mjs";
const FIX =
  'fix: correct the proposal or the queue; the rules are in docs/architecture.md, "Correction loop"';

/** A proposal failing at `commit`; `overrides` replace whole keys. */
function proposal(commit, overrides = {}) {
  return {
    schema: 1,
    class: "missing-evidence",
    level: "test",
    sources: [`${PR}/3`, `${PR}/6`],
    failsAt: { commit, source: `${PR}/3` },
    check: { command: `node ${CHECK}`, files: [CHECK], setup: null },
    rule: "gate:evidence",
    ...overrides,
  };
}

/** A proposal whose check is `check` (files none unless given, no setup unless given). */
function withCheck(commit, check) {
  return proposal(commit, { check: { files: [], setup: null, ...check } });
}

/** The whole output of a refusal before any run of the proposal `path` for `cls` naming `problems`. */
function refusal(path, cls, problems) {
  return [
    `correct propose: ${path}: ${cls} refused; check not run`,
    ...problems.map((problem) => `  ${problem}`),
    FIX,
    "",
  ].join("\n");
}

/** The first line of every proposal that passed the static validation. */
function cites(cls, labels, base) {
  return `correct propose: ${cls}: ${labels.length} occurrences (${labels.join(", ")}); cites ${base}, an ancestor of HEAD`;
}

/** The whole output of a valid proposal for `cls`: its check failed at `base`, passes now. */
function accepted(cls, labels, base) {
  return [
    cites(cls, labels, base),
    `fails at ${base}: exit 1`,
    "passes on the working tree: exit 0",
    `correct propose: ${cls}: valid`,
    "",
  ].join("\n");
}

const EVIDENCE_LABELS = ["acme/widgets#3", "acme/widgets#6"];

/** The whole output of a proposal refused by a run: stdout `lines`, then the refusal. */
function refusedRun(name, base, lines, problem, tail, fix) {
  return [
    cites("missing-evidence", EVIDENCE_LABELS, base),
    ...lines,
    `correct propose: .trellis/proposals/${name}: missing-evidence refused: ${problem}`,
    ...tail,
    fix,
    "",
  ].join("\n");
}

const GUARD = {
  class: "guard-parses-shell-loosely",
  sources: [`${ISSUE}/4`, `${ISSUE}/7`],
};

/** Cases the queue decides: `[file name, proposal, exit, whole output, args]`. */
function queueCases({ base }) {
  const at = (name) => `.trellis/proposals/${name}`;
  const guardFailsAt = { commit: base, source: `${ISSUE}/7` };
  const review = [`${PR}/9#discussion_r101`, `${PR}/9#pullrequestreview-202`];
  return [
    ["valid.json", proposal(base), 0, accepted("missing-evidence", EVIDENCE_LABELS, base)],
    [
      "source-not-queued.json",
      proposal(base, { sources: [`${PR}/3`, `${PR}/6`, `${PR}/12`] }),
      1,
      refusal(at("source-not-queued.json"), "missing-evidence", [
        `sources.2: ${PR}/12 is the source of no queue entry`,
      ]),
    ],
    [
      "foreign-rule.json",
      proposal(base, { ...GUARD, failsAt: guardFailsAt, rule: "gate:lint" }),
      1,
      refusal(at("foreign-rule.json"), GUARD.class, [
        `class: ${GUARD.class} is enforced already: the entry from ${ISSUE}/4 has rule "hook:command-guard", not null or the proposal's "gate:lint"`,
      ]),
    ],
    [
      "same-rule.json",
      proposal(base, { ...GUARD, failsAt: guardFailsAt, rule: "hook:command-guard" }),
      0,
      accepted(GUARD.class, ["acme/widgets#4", "acme/widgets#7"], base),
    ],
    [
      "one-pull-request.json",
      proposal(base, {
        class: "wrong-layer",
        level: "architecture",
        sources: review,
        failsAt: { commit: base, source: review[0] },
      }),
      1,
      refusal(at("one-pull-request.json"), "wrong-layer", [
        "sources: 1 occurrence (acme/widgets#9) of wrong-layer in the queue; a proposal needs at least 2 distinct occurrences (sources of one issue, pull request, review record or commit count once)",
      ]),
    ],
  ];
}

/** Cases the history, the working tree and the schema decide. */
function repoCases({ base, side, head }) {
  const at = (name) => `.trellis/proposals/${name}`;
  const commitCase = (name, commit, problem) => [
    name,
    proposal(commit),
    1,
    refusal(at(name), "missing-evidence", [`failsAt.commit: ${commit} ${problem}`]),
  ];
  return [
    commitCase("commit-unknown.json", "f".repeat(40), "is not a commit of this repository"),
    commitCase("commit-not-an-ancestor.json", side, "is not a strict ancestor of HEAD"),
    commitCase("commit-is-head.json", head, "is HEAD itself, not a strict ancestor of HEAD"),
    [
      "check-file-outside.json",
      proposal(base, {
        check: { command: "node ../evidence.mjs", files: ["../evidence.mjs"], setup: null },
      }),
      1,
      refusal(at("check-file-outside.json"), "missing-evidence", [
        "check.files.0: ../evidence.mjs leaves the repository",
      ]),
    ],
    [
      "reserved-class.json",
      proposal(base, { class: "unclassified" }),
      1,
      [
        `correct propose: ${at("reserved-class.json")} is invalid; check not run`,
        "  class: is a queue state (unclassified, dismissed), not the class of a mistake",
        'fix: correct each named key; the format is in docs/architecture.md, "Correction loop"',
        "",
      ].join("\n"),
    ],
  ];
}

/**
 * A commit of pull request 3 the repository lacks, read from `bundles/pr-3.bundle`: accepted with
 * the two lines the owner compares; the same bundle for pull request 6 is refused.
 */
function pullRequestCases({ head, pr, prHead }) {
  const cited = (number) =>
    proposal(pr, {
      failsAt: { commit: pr, source: `${PR}/3`, pullRequest: { number, bundle: PR_BUNDLE } },
    });
  const six = "refs/pull/6/head";
  return [
    [
      "pull-request-commit.json",
      cited(3),
      0,
      [
        `correct propose: missing-evidence: 2 occurrences (${EVIDENCE_LABELS.join(", ")}); cites ${pr}, a commit of pull request #3 merged as ${head}, from ${PR_BUNDLE} (head ${prHead})`,
        `compare: git bundle list-heads ${PR_BUNDLE} ${PR_REF}`,
        `compare: git ls-remote origin ${PR_REF}`,
        `fails at ${pr}: exit 1`,
        "passes on the working tree: exit 0",
        "correct propose: missing-evidence: valid",
        "",
      ].join("\n"),
    ],
    [
      "pull-request-ref-missing.json",
      cited(6),
      1,
      [
        "correct propose: .trellis/proposals/pull-request-ref-missing.json: missing-evidence refused; check not run",
        `  failsAt.pullRequest.bundle: ${PR_BUNDLE} has no ${six} (it holds ${PR_REF})`,
        "  failsAt.pullRequest.number: no commit of HEAD's first-parent history has a subject ending in (#6), as the pull request's squash merge would",
        `fix: cite a commit of the pull request that HEAD does not contain, carried in a bundle made in a temporary bare repository (git fetch <repository URL> <default branch>:base ${six}:${six}, then git bundle create ${PR_BUNDLE} ${six} ^base); the rules are in docs/architecture.md, "Correction loop"`,
        "",
      ].join("\n"),
    ],
  ];
}

const PASS_FIX =
  "fix: the check must pass on what this branch ships: correct the check, or remove the mistake it still finds from the working tree";
const SETUP_FIX =
  "fix: setup runs in a copy without .git or node_modules and must install what the check needs there (this repository: pnpm install --frozen-lockfile --offline --ignore-scripts)";
const START_FIX =
  "fix: a script the check runs belongs in check.files, a tool it needs comes from check.setup or PATH; exit 126 or 127 is never the failure a check looks for";

/** Cases the runs decide: a check that never passes, a failing setup, one that cannot start or ends late. */
function runCases({ base }) {
  return [
    [
      "fails-on-the-working-tree.json",
      withCheck(base, { command: "test -e .trellis/evidence/2" }),
      1,
      refusedRun(
        "fails-on-the-working-tree.json",
        base,
        [`fails at ${base}: exit 1`],
        "the check exits 1 on the working tree; it must pass there",
        ["the check printed nothing on the working tree"],
        PASS_FIX,
      ),
    ],
    [
      "setup-fails.json",
      withCheck(base, {
        command: "true",
        setup: "echo no package.json here; test -e package.json",
      }),
      1,
      refusedRun(
        "setup-fails.json",
        base,
        [],
        `setup exits 1 at ${base}`,
        [`output of setup at ${base}, the copy's path shown as <copy>:`, "  no package.json here"],
        SETUP_FIX,
      ),
    ],
    [
      "cannot-start.json",
      // The shell's "not found" text differs between dash and bash: kept out of the output.
      withCheck(base, { command: "trellis-check-not-installed 2>/dev/null" }),
      1,
      refusedRun(
        "cannot-start.json",
        base,
        [],
        `the check cannot start at ${base}: exit 127 (command not found)`,
        [`the check printed nothing at ${base}`],
        START_FIX,
      ),
    ],
    [
      "times-out.json",
      withCheck(base, { command: "sleep 30" }),
      1,
      refusedRun(
        "times-out.json",
        base,
        [],
        `the check timed out after 1 s at ${base}`,
        [`the check printed nothing at ${base}`],
        "fix: make the check faster, or allow more with --timeout <seconds>",
      ),
      ["--timeout", "1"],
    ],
  ];
}

/**
 * What must not change: status, every ref, HEAD, the worktrees, the object store (a bundle is
 * never read into it), the queue's bytes.
 */
function snapshot(dir) {
  return JSON.stringify([
    gitAt(["status", "--porcelain", "--ignored", "--untracked-files=all"], dir, "2026-11-04"),
    gitAt(["for-each-ref", "--format=%(refname) %(objectname)"], dir, "2026-11-04"),
    gitAt(["rev-parse", "HEAD"], dir, "2026-11-04"),
    gitAt(["worktree", "list", "--porcelain"], dir, "2026-11-04"),
    gitAt(["count-objects", "-v"], dir, "2026-11-04"),
    readFileSync(join(dir, QUEUE), "utf8"),
  ]);
}

/**
 * Asserts the repository is as `before`, has one worktree, and no copy is left in `copies` (the
 * `TMPDIR` of every run).
 */
function expectUntouched(dir, before, copies, label) {
  const problems = [];
  if (snapshot(dir) !== before) problems.push("the repository changed");
  const worktrees = gitAt(["worktree", "list"], dir, "2026-11-04").split("\n");
  if (worktrees.length !== 1) problems.push(`${worktrees.length} worktrees`);
  const left = readdirSync(copies);
  if (left.length > 0) problems.push(`copies left: ${left.join(", ")}`);
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
}

/** Runs `trellis correct propose` on the proposal `name` with the copies in `copies`. */
function runPropose(dir, copies, name, args) {
  const argv = ["correct", "propose", `.trellis/proposals/${name}`, ...args];
  const result = spawnSync(process.execPath, [BIN, ...argv], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, TMPDIR: copies },
  });
  if (result.error) throw result.error;
  return { argv, code: result.status ?? 1, out: result.stdout + result.stderr };
}

/** One `propose` run of the proposal file `name`: exact output and exit, nothing changed after. */
function propose(context, [name, , exit, expected, args = []]) {
  const { dir, copies, before } = context;
  const label = name.replace(/\.json$/, "").replaceAll("-", " ");
  const { argv, code, out } = runPropose(dir, copies, name, args);
  console.log(`## ${label}`);
  console.log(`$ trellis ${argv.join(" ")}   (cwd: temp copy)`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  expectUntouched(dir, before, copies, label);
  console.log("ok: repository unchanged, one worktree, no copy left\n");
}

/** Resolves once `pid` is gone or a zombie; another process tree's end has no event here. */
async function gone(pid) {
  for (let attempt = 0; attempt < 600; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    if (stat.stdout.trim().startsWith("Z")) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new DriveFailure(`process ${pid} still runs a minute after SIGTERM`);
}

/** The PID the check writes to `file`, once it is there. */
async function pidFrom(file) {
  for (let attempt = 0; attempt < 1200; attempt++) {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (/^\d+\n$/.test(text)) return Number(text);
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new DriveFailure(`the check never wrote ${file}`);
}

/** `propose` ended by SIGTERM while its check runs: the group dies, the copies go. */
async function proposeTerminated(context, base) {
  const { dir, copies, before } = context;
  const pidFile = join(makeTempDir(), "sleep.pid");
  const name = "terminated.json";
  const command = `sleep 300 & echo $! > ${pidFile}; wait`;
  writeFileSync(
    join(dir, ".trellis/proposals", name),
    JSON.stringify(withCheck(base, { command })),
  );
  const argv = [BIN, "correct", "propose", `.trellis/proposals/${name}`];
  const child = spawn(process.execPath, argv, {
    cwd: dir,
    env: { ...ENV, TMPDIR: copies },
    stdio: "ignore",
  });
  const exited = new Promise((done) => child.on("exit", (_code, signal) => done(signal)));
  const pid = await pidFrom(pidFile);
  child.kill("SIGTERM");
  const signal = await exited;
  await gone(pid);
  console.log("## terminated: SIGTERM while the check runs");
  console.log(`propose ended by ${signal}; the check's process is gone`);
  if (signal !== "SIGTERM") throw new DriveFailure(`terminated: ended by ${signal}, not SIGTERM`);
  rmSync(join(dir, ".trellis/proposals", name));
  expectUntouched(dir, before, copies, "terminated");
  console.log("ok: repository unchanged, one worktree, no copy left\n");
}

/**
 * Commits the fixture's queue as `base`, a `side` branch commit and `head` on `main` with the
 * evidence `checks/evidence.mjs` looks for; fixed SHAs. The check stays untracked: it exists only
 * in the working tree, so the copy of `base` gets it only through `check.files`.
 */
function buildHistory(dir) {
  const check = readFileSync(join(dir, CHECK), "utf8");
  rmSync(join(dir, "checks"), { recursive: true });
  initRepo(dir, [OWNER_MARKER]);
  const base = commitAt(dir, "base: the failing commit", "2026-11-01T10:00:00Z", {});
  const pull = pullRequestBranch(dir);
  gitAt(["switch", "-q", "-c", "side"], dir, "2026-11-02T10:00:00Z");
  const side = commitAt(dir, "side: not on main", "2026-11-02T10:00:00Z", { "side.txt": "x\n" });
  gitAt(["switch", "-q", "main"], dir, "2026-11-02T10:00:00Z");
  mkdirSync(join(dir, ".trellis/evidence/1"), { recursive: true });
  const head = commitAt(
    dir,
    "head: the squash merge of pull request 3 (#3)",
    "2026-11-03T10:00:00Z",
    {
      "app.js": "export {};\n",
      ".trellis/evidence/1/evidence.json": "{}\n",
    },
  );
  mkdirSync(join(dir, "checks"));
  writeFileSync(join(dir, CHECK), check);
  mkdirSync(join(dir, "bundles"));
  const date = "2026-11-03T12:00:00Z";
  gitAt(["bundle", "create", "-q", join(dir, PR_BUNDLE), `main..${PR_REF}`], pull.clone, date);
  return { base, side, head, pr: pull.pr, prHead: pull.prHead };
}

const PR_REF = "refs/pull/3/head";
const PR_BUNDLE = "bundles/pr-3.bundle";

/**
 * Pull request 3 in a clone made at `base`, as GitHub keeps it after its branch is deleted: `pr`
 * (no `.trellis/evidence` yet, so the check fails there) and `prHead` under `refs/pull/3/head`.
 * The repository never gets their objects; only the bundle made from the clone carries them.
 */
function pullRequestBranch(dir) {
  const date = "2026-11-01T12:00:00Z";
  const clone = join(makeTempDir(), "clone");
  gitAt(["clone", "-q", dir, clone], dir, date);
  gitAt(["switch", "-q", "-c", "feature"], clone, date);
  const pr = commitAt(clone, "pr: the commit the review saw", date, { "pr.txt": "x\n" });
  const prHead = commitAt(clone, "pr: the review fix", date, { "pr.txt": "y\n" });
  gitAt(["update-ref", PR_REF, prHead], clone, date);
  return { clone, pr, prHead };
}

export default async function drive() {
  const dir = copyFixture("corrections/proposals/repo");
  const copies = join(makeTempDir(), "tmp");
  mkdirSync(copies);
  const shas = buildHistory(dir);
  const cases = [
    ...queueCases(shas),
    ...repoCases(shas),
    ...pullRequestCases(shas),
    ...runCases(shas),
  ];
  // All proposal files exist before the snapshot, untracked, where the convention puts them.
  mkdirSync(join(dir, ".trellis/proposals"));
  for (const [name, content] of cases) {
    writeFileSync(join(dir, ".trellis/proposals", name), `${JSON.stringify(content, null, 2)}\n`);
  }
  const context = { dir, copies, before: snapshot(dir) };
  for (const testCase of cases) propose(context, testCase);
  await proposeTerminated(context, shas.base);
  const report = runReport(dir);
  if (report !== REPORT) {
    throw new DriveFailure(
      `report: expected ${JSON.stringify(REPORT)}, got ${JSON.stringify(report)}`,
    );
  }
  console.log(`## report lists what propose accepts\n${report}ok\n`);
}

const REPORT =
  "missing-evidence 2\ntriage: 2 entries are unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)\n";

/** `trellis correct report` in `dir`: the classes propose can accept, not the one-PR or enforced one. */
function runReport(dir) {
  const result = spawnSync(process.execPath, [BIN, "correct", "report"], {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  return result.stdout + result.stderr;
}
