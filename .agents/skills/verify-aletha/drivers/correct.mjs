// Driver of features/correct.md: `aletha correct add|check|collect|report`. Contract: ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  expectExact,
  expectRun,
  git,
  gitAt,
  initRepo,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

const LOCAL_POLICY = "policy/cases/valid/tracker-local-without-board.json";

export const fixtures = [
  "corrections/queue/.aletha/corrections.jsonl",
  "corrections/invalid/.aletha/corrections.jsonl",
  "corrections/repo/src/app.js",
  "corrections/triage/corrections.jsonl",
  "corrections/reviews/.aletha/evidence/173/review.json",
  "corrections/github/snapshot.json",
  "corrections/github/.aletha/policy.json",
  "corrections/screening/review-snapshot.json",
  "decide/doctor-policy.json",
  LOCAL_POLICY,
];

/**
 * Asserts that `correct check`, the command of the gate row `corrections` (built-in
 * `aletha/corrections`, #593), accepts the queue at `file` of `dir`, counting every line.
 */
function expectGateAcceptsQueue(dir, file) {
  const lines = readFileSync(join(dir, file), "utf8").split("\n").length - 1;
  expectExact({
    label: "the gate row corrections accepts the queue the CLI wrote",
    args: ["correct", "check", "--file", file],
    cwd: dir,
    exit: 0,
    out: `corrections ok: ${lines} line(s)\n`,
  });
}

/** The line `report` ends with while `count` entries are unclassified. */
const TRIAGE_LINE = (count) =>
  `triage: ${count} ${count === 1 ? "entry is" : "entries are"} unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)\n`;

/** Asserts the class and note of every entry in the queue `file` of `dir`, as `<class> <note>`. */
function expectQueuedNotes(dir, file, expected) {
  console.log(`## ${file}: every collected entry is unclassified, its note starts with its kind`);
  const notes = readFileSync(join(dir, file), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((entry) => `${entry.class} ${entry.note}`);
  if (JSON.stringify(notes) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `${file} holds ${JSON.stringify(notes)}, expected ${JSON.stringify(expected)}`,
    );
  }
  console.log(`${notes.join("\n")}\nok\n`);
}

/** The skip line `collect` prints for the unparsable record the review step commits. */
const SKIPPED_NINE = (sha) =>
  `skipped .aletha/evidence/9/review.json at ${sha.slice(0, 7)}: findings.0.resolution: major finding has no resolution; it needs "fixed", "ticket:#<n>", or "wontfix: <reason>"`;

/**
 * In the copy of `fixtures/corrections/reviews/` (the review record of #173 as it is on this
 * repo's main: 2 major, 3 minor, 7 nit findings), commits that record together with an unparsable
 * record of #9 and a proof transcript holding a tagged comment, as one ticket's merge does, then
 * collects: exactly the two majors of #173, a skip line for #9, nothing from the transcript, and
 * nothing new on a second run or after a later commit edits both records.
 */
function driveReviewRecords(reviews, tag) {
  initRepo(reviews, [OWNER_MARKER]);
  mkdirSync(join(reviews, ".aletha/evidence/9"), { recursive: true });
  const unresolved = { severity: "major", file: "src/a.js", line: 1, summary: "Loops forever." };
  const record9 = (findings) =>
    `${JSON.stringify({ schema: 1, issue: 9, reviewer: "r", changedHash: "a".repeat(64), verdict: "changes-requested", findings }, null, 2)}\n`;
  const merged = commitAt(reviews, "feat(gates): budget (#205)", "2026-11-22T10:00:00Z", {
    ".aletha/evidence/9/review.json": record9([unresolved]),
    ".aletha/evidence/173/P1.txt": `$ node run.js\n  retry(); // ${tag}: quoted by a proof\n`,
  });
  const record = ".aletha/evidence/173/review.json";
  const since = "main since 2026-01-01";
  expectExact({
    label: "collect adds the two major findings of #173 and skips the unparsable record of #9",
    args: ["correct", "collect", "--since", "2026-01-01"],
    cwd: reviews,
    exit: 0,
    out: [
      SKIPPED_NINE(merged),
      `+ unclassified ${merged}:${record}#finding-1`,
      `+ unclassified ${merged}:${record}#finding-2`,
      `correct collect: 2 entries added to .aletha/corrections.jsonl (0 revert, 0 workaround comment, 2 review finding), 0 already queued; ${since}`,
      "",
    ].join("\n"),
  });
  expectGateAcceptsQueue(reviews, ".aletha/corrections.jsonl");
  expectQueuedNotes(reviews, ".aletha/corrections.jsonl", [
    "unclassified review finding: major, fixed on #173 at packages/cli/src/gate/run-exec.ts:121: The budget can be overrun. `executeCheck` resolves only on `close`, so a process that leaves the check's group (setsid, or `spawn(..., {…",
    "unclassified review finding: major, fixed on #173 at packages/cli/src/gate/run-exec.ts:81: Killing the gate leaves the running check behind. Each check runs in its own process group (`detached: true`), so Ctrl-C, or a hook runne…",
  ]);
  const again = `correct collect: 0 entries added to .aletha/corrections.jsonl (0 revert, 0 workaround comment, 0 review finding), 2 already queued; ${since}\n`;
  expectExact({
    label: "a second collect adds nothing and still names the unparsable record",
    args: ["correct", "collect", "--since", "2026-01-01"],
    cwd: reviews,
    exit: 0,
    out: `${SKIPPED_NINE(merged)}\n${again}`,
  });
  const edited = readFileSync(join(reviews, record), "utf8").replace('"major"', '"blocker"');
  commitAt(reviews, "fix: review round 2", "2026-11-23T10:00:00Z", {
    [record]: edited,
    ".aletha/evidence/9/review.json": record9([{ ...unresolved, resolution: "fixed" }]),
  });
  expectExact({
    label: "records edited by a later commit are read at the commit that added them only",
    args: ["correct", "collect", "--since", "2026-01-01"],
    cwd: reviews,
    exit: 0,
    out: `${SKIPPED_NINE(merged)}\n${again}`,
  });
}

/** The counts of the summary line with `--github`: the git kinds, then the GitHub kinds. */
const GITHUB_COUNTS = (pr, requested, comment) =>
  `0 revert, 0 workaround comment, 0 review finding, ${pr} closed agent PR, ${requested} changes requested, ${comment} review comment`;

/**
 * In the copy of `fixtures/corrections/github/` (a `correct fetch` snapshot of acme/widgets since
 * 2026-11-01 and a policy with branchPrefix `agent/`) as a repo with an acme/widgets origin,
 * collects since 2026-11-10: exactly the close of agent PR #7, the human change request on #8 and
 * the human thread start on #8; nothing from #5 (closed before the date), the bot, PR-author and
 * deleted-account signals, the comment, dismissed and approval reviews, the `smoke/` probe #9 or
 * the merged #10; nothing on a second run; a `--since` before the snapshot is refused.
 */
function driveGithubSnapshot(github) {
  initRepo(github, [OWNER_MARKER]);
  commitAt(github, "base", "2026-11-01T10:00:00Z", {});
  gitAt(["remote", "add", "origin", "git@github.com:acme/widgets.git"], github, "2026-11-01");
  const line = "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-23T12:00:00Z";
  const pull = "https://github.com/acme/widgets/pull";
  const { branchPrefix } = JSON.parse(readFileSync(join(github, ".aletha/policy.json"), "utf8"));
  const args = ["correct", "collect", "--since", "2026-11-10", "--github", "snapshot.json"];
  expectExact({
    label: "collect --github adds the closed agent PR, the human change request and thread start",
    args,
    cwd: github,
    exit: 0,
    out: [
      line,
      `+ unclassified ${pull}/7`,
      `+ unclassified ${pull}/8#pullrequestreview-3001`,
      `+ unclassified ${pull}/8#discussion_r4001`,
      `correct collect: 3 entries added to .aletha/corrections.jsonl (${GITHUB_COUNTS(1, 1, 1)}), 0 already queued; main since 2026-11-10`,
      "",
    ].join("\n"),
  });
  expectGateAcceptsQueue(github, ".aletha/corrections.jsonl");
  expectQueuedNotes(github, ".aletha/corrections.jsonl", [
    `unclassified closed agent PR: #7 (${branchPrefix}7-retry-the-login) closed without merge`,
    "unclassified changes requested: on agent PR #8",
    "unclassified review comment: on agent PR #8 at src/app.ts:12",
  ]);
  expectExact({
    label: "a second collect --github adds nothing: the links are already queued",
    args,
    cwd: github,
    exit: 0,
    out: `${line}\ncorrect collect: 0 entries added to .aletha/corrections.jsonl (${GITHUB_COUNTS(0, 0, 0)}), 3 already queued; main since 2026-11-10\n`,
  });
  expectExact({
    label: "a --since before the snapshot's since is refused",
    args: ["correct", "collect", "--since", "2026-10-31", "--github", "snapshot.json"],
    cwd: github,
    exit: 1,
    out: [
      "correct collect: --since 2026-10-31 is before the snapshot's since 2026-11-01; it holds no signals from before then; nothing written",
      "fix: collect --since 2026-11-01 or later, or fetch again with `aletha correct fetch --since 2026-10-31`",
      "",
    ].join("\n"),
  });
}

/** `correct check` in `dir` exits `exit` and prints exactly `lines`, each on its own line. */
function expectCheck(label, dir, exit, ...lines) {
  const out = lines.map((line) => `${line}\n`).join("");
  expectExact({ label, args: ["correct", "check"], cwd: dir, exit, out });
}

/**
 * Runs the `add` of `args` that appended `last` to the queue in `dir` again: it must refuse, name
 * the line of `last` and leave the queue byte for byte as it was. After a local midnight since the
 * first run (`today` is no longer its date) there is nothing to refuse and the step is left out.
 */
function expectRepeatedAddRefused(dir, args, last, today) {
  if (JSON.parse(last).date !== today) {
    console.log("## a repeated add: left out, the local date changed since the first one\n");
    return;
  }
  const file = join(dir, ".aletha/corrections.jsonl");
  const before = readFileSync(file, "utf8");
  const line = before.split("\n").indexOf(last) + 1;
  expectExact({
    label: "add refuses the same entry again, names its line, writes nothing",
    args,
    cwd: dir,
    exit: 1,
    out: `correct add: line ${line} of .aletha/corrections.jsonl is already this entry; nothing written\n`,
  });
  if (readFileSync(file, "utf8") !== before) {
    throw new DriveFailure("the refused add changed the queue");
  }
}

/** `text` as a regular expression that matches it literally. */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Local mode: a repository without Aletha files and its local folder under a temp `ALETHA_HOME`,
 * built by hand where `aletha local path` names it. `add`, `check` and `report` use the local
 * folder's queue and name it by its absolute path; `collect` and `propose` without `--file` are
 * refused naming `--file` and write nothing; a relative `ALETHA_HOME` is refused by name; the
 * work tree's `git status --porcelain` stays empty throughout.
 */
function driveLocalFolder() {
  const tree = join(makeTempDir(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/app.js"), "export {};\n");
  initRepo(tree, []);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const env = { ...ENV, ALETHA_HOME: join(makeTempDir(), "home") };
  const run = (args, home = env.ALETHA_HOME) => {
    const result = spawnSync(process.execPath, [BIN, ...args], {
      cwd: tree,
      encoding: "utf8",
      env: { ...env, ALETHA_HOME: home },
    });
    if (result.error) throw result.error;
    return { code: result.status ?? 1, out: result.stdout + result.stderr };
  };
  const folder = run(["local", "path"]).out.match(/no local folder \((.+)\);/)?.[1];
  if (folder === undefined) throw new DriveFailure("aletha local path named no folder");
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, LOCAL_POLICY), join(folder, ".aletha/policy.json"));
  const queue = join(folder, ".aletha/corrections.jsonl");
  const expectLocal = (label, args, exit, expected, home = env.ALETHA_HOME) => {
    const { code, out } = run(["correct", ...args], home);
    console.log(`## local folder: ${label}`);
    console.log(`$ ALETHA_HOME=${home} aletha correct ${args.join(" ")}   (cwd: temp repo)`);
    process.stdout.write(out);
    console.log(`exit ${code}`);
    if (code !== exit || !expected.test(out)) {
      throw new DriveFailure(`local folder: ${label}: got exit ${code} and ${JSON.stringify(out)}`);
    }
    const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: tree,
      encoding: "utf8",
      env,
    });
    if (status.status !== 0 || status.stdout !== "") {
      throw new DriveFailure(`local folder: ${label}: the work tree changed: ${status.stdout}`);
    }
    console.log("git status --porcelain: empty\nok\n");
  };
  for (const pull of ["3", "6"]) {
    const source = `https://github.com/acme/widgets/pull/${pull}`;
    expectLocal(
      `add appends PR ${pull} to the local folder's queue`,
      ["add", "--class", "missing-evidence", "--source", source, "--note", "No proof run."],
      0,
      new RegExp(`^correct add: appended missing-evidence \\(.+\\) to ${literal(queue)}\\n$`),
    );
  }
  /** Asserts the local folder's queue holds `count` lines and nothing else was written beside it. */
  const expectQueueLines = (count) => {
    const lines = readFileSync(queue, "utf8").trimEnd().split("\n");
    const files = readdirSync(join(folder, ".aletha")).sort().join(",");
    if (lines.length !== count || files !== "corrections.jsonl,policy.json") {
      throw new DriveFailure(`local folder: ${lines.length} queue lines, .aletha holds ${files}`);
    }
  };
  expectQueueLines(2);
  expectLocal(
    "check reads the local folder's queue",
    ["check"],
    0,
    /^corrections ok: 2 line\(s\)\n$/,
  );
  expectLocal("report reads it", ["report"], 0, /^missing-evidence 2\n$/);
  expectLocal(
    "collect without --file is not part of local mode",
    ["collect", "--since", "2020-01-01"],
    1,
    new RegExp(
      `^correct collect: not part of local mode: it reads committed history, and this repository keeps its Aletha files in ${literal(folder)}; pass --file <path> for a queue of your choice\\n$`,
    ),
  );
  expectQueueLines(2);
  const proposal = join(makeTempDir(), "proposal.json");
  writeFileSync(
    proposal,
    JSON.stringify({
      schema: 1,
      class: "missing-evidence",
      level: "test",
      sources: ["https://github.com/acme/widgets/pull/3", "https://github.com/acme/widgets/pull/6"],
      failsAt: { commit: "a".repeat(40), source: "https://github.com/acme/widgets/pull/3" },
      check: { command: "node check.mjs", files: ["check.mjs"], setup: null },
      rule: "gate:evidence",
    }),
  );
  expectLocal(
    "propose without --file is not part of local mode",
    ["propose", proposal, "--no-run"],
    1,
    new RegExp(
      `^correct propose: not part of local mode: it reads a cited commit, and this repository keeps its Aletha files in ${literal(folder)}; pass --file <path> for a queue of your choice\\n$`,
    ),
  );
  expectQueueLines(2);
  expectLocal(
    "a relative ALETHA_HOME is refused by name",
    ["report"],
    1,
    /^correct: ALETHA_HOME must be an absolute path, got "relative\/home"\n$/,
    "relative/home",
  );
}

/**
 * An opted-in repository whose loopback model could be reached, with an untagged comment on
 * `main` and a private capture of review starts: without calibrated bands `collect` asks nothing,
 * queues every deterministic signal, no untagged comment, and says why on stderr.
 */
async function driveUncalibratedScreening() {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const dir = makeTempDir();
    const read = (path) => JSON.parse(readFileSync(join(FIXTURES, path), "utf8"));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const policy = {
      ...read("decide/doctor-policy.json"),
      board: { repo: "acme/widgets" },
      decisionModel: { provider: "local", model: "kev-latest", baseUrl },
    };
    initRepo(dir, [OWNER_MARKER, "capture.json"]);
    for (const folder of [".aletha", "src"]) mkdirSync(join(dir, folder));
    commitAt(dir, "feat: names", "2026-11-14T10:00:00Z", {
      ".aletha/policy.json": JSON.stringify(policy),
      "src/app.js": "// temporary until the names settle\nexport {};\n",
    });
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
    git(["remote", "add", "origin", "git@github.com:acme/widgets.git"], dir);
    writeFileSync(
      join(dir, "capture.json"),
      JSON.stringify(read("corrections/screening/review-snapshot.json")),
    );
    const args = ["correct", "collect", "--since", "2026-11-10", "--github", "capture.json"];
    // No CI, gate or proof variable: each of them turns screening off before this state shows.
    const env = { PATH: ENV.PATH, HOME: dir, ALETHA_HOME: join(dir, "state"), NO_COLOR: "1" };
    const child = spawn(process.execPath, [BIN, ...args], { cwd: dir, env });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (out += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (err += text));
    await once(child, "close");
    console.log(
      `## a reachable model without calibrated bands is not asked\n$ aletha ${args.join(" ")}`,
    );
    process.stdout.write(out + err);
    const pull = "https://github.com/acme/widgets/pull";
    const sources = ["7", "8#pullrequestreview-3001"]
      .concat([4001, 4002, 4003].map((id) => `8#discussion_r${id}`))
      .concat([4101, 4102].map((id) => `12#discussion_r${id}`));
    const expected = [
      "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-23T12:00:00Z",
      ...sources.map((source) => `+ unclassified ${pull}/${source}`),
      `correct collect: 7 entries added to .aletha/corrections.jsonl (${GITHUB_COUNTS(1, 1, 5)}), 0 already queued; main since 2026-11-10`,
      "",
    ].join("\n");
    const note =
      "correct collect: screening not calibrated: the decision model is not asked, every signal is kept\n";
    if (child.exitCode !== 0 || out !== expected || err !== note || requests.length !== 0) {
      throw new DriveFailure(
        `not calibrated: exit ${child.exitCode}, ${requests.length} request(s), ${JSON.stringify(out + err)}`,
      );
    }
    console.log("exit 0; stub saw no request\nok\n");
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

export default async function drive() {
  withFixtures(
    [
      "corrections/queue",
      "corrections/invalid",
      "corrections/repo",
      "corrections/triage",
      "corrections/reviews",
      "corrections/github",
    ],
    (queue, invalid, repo, triage, reviews, github) => {
      const tag = "HACK";
      const pad = (n) => String(n).padStart(2, "0");
      const localToday = (d = new Date()) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      // Sampled on both sides of the run, so a drive across local midnight passes too.
      const dateBefore = localToday();
      for (const dir of [queue, invalid, repo]) initRepo(dir, [OWNER_MARKER]);
      expectExact({
        label: "report lists the class with two unenforced entries, not the enforced or single one",
        args: ["correct", "report"],
        cwd: queue,
        exit: 0,
        out: "missing-evidence 2\n",
      });
      expectCheck("check accepts the queue", queue, 0, "corrections ok: 5 line(s)");
      const flaky = [
        "correct",
        "add",
        "--class",
        "flaky-test",
        "--source",
        "https://github.com/acme/widgets/pull/8",
        "--note",
        "A test raced its own temp directory.",
      ];
      expectRun({
        label: "add appends a second flaky-test entry with today's date",
        args: flaky,
        cwd: queue,
        exit: 0,
        includes: ["correct add: appended flaky-test (", ") to .aletha/corrections.jsonl\n"],
      });
      const dates = new Set([dateBefore, localToday()]);
      const last = readFileSync(join(queue, ".aletha/corrections.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .at(-1);
      const expected = [...dates].map((date) =>
        JSON.stringify({
          date,
          class: "flaky-test",
          source: "https://github.com/acme/widgets/pull/8",
          note: "A test raced its own temp directory.",
          rule: null,
        }),
      );
      if (!expected.includes(last)) {
        throw new DriveFailure(`add wrote ${last}, expected ${expected.join(" or ")}`);
      }
      expectRepeatedAddRefused(queue, flaky, last, localToday());
      expectGateAcceptsQueue(queue, ".aletha/corrections.jsonl");
      expectExact({
        label: "report now lists both classes, by name at equal counts",
        args: ["correct", "report"],
        cwd: queue,
        exit: 0,
        out: "flaky-test 2\nmissing-evidence 2\n",
      });
      expectExact({
        label:
          "report lists the real class, never unclassified or dismissed, and counts the triage",
        args: ["correct", "report", "--file", "corrections.jsonl"],
        cwd: triage,
        exit: 0,
        out: `missing-evidence 2\n${TRIAGE_LINE(3)}`,
      });
      const missing = ".aletha/corrections.jsonl is missing; create it empty";
      expectCheck("check refuses a missing queue in Stage 0's words", repo, 1, missing);
      // The triage copy is no git repo: check reads `.aletha/corrections.jsonl` there.
      const outside = "outside a git repo check reads the working directory's queue";
      expectCheck(`${outside}: none yet`, triage, 1, missing);
      for (const dir of [repo, triage]) {
        if (existsSync(join(dir, ".aletha"))) throw new DriveFailure("check created the queue");
      }
      mkdirSync(join(triage, ".aletha"));
      copyFileSync(join(triage, "corrections.jsonl"), join(triage, ".aletha/corrections.jsonl"));
      expectCheck(`${outside}: all 8 lines`, triage, 0, "corrections ok: 8 line(s)");

      // Fixed identity and dates give the same SHAs on every drive.
      commitAt(repo, "base", "2020-01-01T10:00:00Z", {});
      const hack = commitAt(repo, "feat: retry", "2026-11-01T10:00:00Z", {
        "src/app.js": `const a = 1;\n  retry(); // ${tag}: the API drops the first call\nexport { a };\n`,
      });
      const cache = commitAt(repo, "feat: cache", "2026-11-02T10:00:00Z", { "cache.txt": "x\n" });
      gitAt(["revert", "--no-edit", cache], repo, "2026-11-03T10:00:00Z");
      const reverted = gitAt(["rev-parse", "HEAD"], repo, "2026-11-03T10:00:00Z");
      const shownSince = "main since 2026-01-01";
      expectExact({
        label: "collect adds the workaround comment and the revert since the date",
        args: ["correct", "collect", "--since", "2026-01-01"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified ${hack}:src/app.js:2`,
          `+ unclassified ${reverted}`,
          `correct collect: 2 entries added to .aletha/corrections.jsonl (1 revert, 1 workaround comment, 0 review finding), 0 already queued; ${shownSince}`,
          "",
        ].join("\n"),
      });
      expectCheck("check accepts the collected queue", repo, 0, "corrections ok: 2 line(s)");
      expectQueuedNotes(repo, ".aletha/corrections.jsonl", [
        `unclassified workaround comment: ${tag} comment added in src/app.js:2: the API drops the first call`,
        `unclassified revert: Revert "feat: cache"`,
      ]);
      expectExact({
        label: "report lists no class for collected signals, only the triage count",
        args: ["correct", "report"],
        cwd: repo,
        exit: 0,
        out: TRIAGE_LINE(2),
      });
      expectExact({
        label: "a second collect adds nothing: the sources are already queued",
        args: ["correct", "collect", "--since", "2026-01-01"],
        cwd: repo,
        exit: 0,
        out: `correct collect: 0 entries added to .aletha/corrections.jsonl (0 revert, 0 workaround comment, 0 review finding), 2 already queued; ${shownSince}\n`,
      });
      expectExact({
        label: "a later --since leaves out the older comment commit",
        args: ["correct", "collect", "--since", "2026-11-02", "--file", "later.jsonl"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified ${reverted}`,
          "correct collect: 1 entry added to later.jsonl (1 revert, 0 workaround comment, 0 review finding), 0 already queued; main since 2026-11-02",
          "",
        ].join("\n"),
      });
      gitAt(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo, "2026-11-04");
      expectExact({
        label: "with a GitHub origin the sources are blob and commit URLs",
        args: ["correct", "collect", "--since", "2026-01-01", "--file", "github.jsonl"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified https://github.com/acme/widgets/blob/${hack}/src/app.js#L2`,
          `+ unclassified https://github.com/acme/widgets/commit/${reverted}`,
          `correct collect: 2 entries added to github.jsonl (1 revert, 1 workaround comment, 0 review finding), 0 already queued; ${shownSince}`,
          "",
        ].join("\n"),
      });
      expectExact({
        label: "an impossible --since date is rejected",
        args: ["correct", "collect", "--since", "2026-02-30"],
        cwd: repo,
        exit: 1,
        out: 'correct collect: --since must be a YYYY-MM-DD date, got "2026-02-30"\n',
      });

      const invalidQueue = readFileSync(join(invalid, ".aletha/corrections.jsonl"), "utf8");
      const named = [
        "correct: .aletha/corrections.jsonl is invalid; nothing written",
        "  .aletha/corrections.jsonl:2: class: must be kebab-case (a-z, 0-9, -)",
        "fix: correct each named line; the line format is in the `correct` skill",
        "",
      ].join("\n");
      expectExact({
        label: "report refuses an invalid queue, naming line and key",
        args: ["correct", "report"],
        cwd: invalid,
        exit: 1,
        out: named,
      });
      expectExact({
        label: "add refuses to append to an invalid queue",
        args: ["correct", "add", "--class", "flaky-test", "--source", "s", "--note", "n"],
        cwd: invalid,
        exit: 1,
        out: named,
      });
      expectCheck(
        "check names the line and key in Stage 0's words",
        invalid,
        1,
        '.aletha/corrections.jsonl:2: "class" must be kebab-case (a-z, 0-9, -)',
      );
      if (readFileSync(join(invalid, ".aletha/corrections.jsonl"), "utf8") !== invalidQueue) {
        throw new DriveFailure("add or check changed the invalid queue");
      }
      console.log("## the invalid queue is unchanged\nok\n");

      driveReviewRecords(reviews, tag);
      driveGithubSnapshot(github);
      driveLocalFolder();
    },
  );
  await driveUncalibratedScreening();
}
