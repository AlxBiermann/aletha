// Driver of features/hook-stop.md: `aletha hook stop` and `aletha hook start`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  ROOT,
  git,
  initRepo,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "hook/repo/.aletha/policy.json",
  "hook/repo/red.json",
  "hook/repo/green.json",
  "hook/repo/changing.json",
  "hook/repo/next.json",
  "hook/repo/handoff.json",
  "hook/repo/skip.json",
  "hook/repo/skip-unknown.json",
  "hook/repo/cut-off.json",
  "hook/repo/red-cut-off.json",
  "hook/input/cursor-stop.json",
  "hook/input/codex-stop.json",
  "usage/claude-transcript.jsonl",
];

const REPO = "hook/repo";
/** A ticket branch under the fixture policy's prefix `bot/`, issue 7. */
const TICKET = "bot/7-probe";
const STATE = ".aletha/.cache/stop-state.json";
const FRESH = '{"stop_hook_active":false}';
const ACTIVE = '{"stop_hook_active":true}';

const RED_REPORT = [
  "✔ always-green",
  "✖ always-red",
  "",
  "✖ always-red",
  "red on purpose",
  "fix: make it green",
  "",
  "gate: RED (always-red)",
].join("\n");
const NEXT =
  "Fix the cause; the session can end once the gate is green. Blocked on a human decision: " +
  "record it as your workflow says (`.aletha/.cache/blocked-7` lets the session stop).";
const RED_REASON = `${RED_REPORT}\n\n${NEXT}`;
/** The default hand-over step of round `n`, issue 7. */
const handoff = (n) =>
  `Round ${n} and the gate is still red: stop fixing. Hand over to a human: say what each round ` +
  "tried and what is still red, as your workflow says (`.aletha/.cache/blocked-7` lets the session stop).";
const HANDOFF_REASON = `${RED_REPORT}\n\n${handoff(3)}`;
/** `stop.next` of `next.json`, its two `{issue}` filled in with 7. */
const CONFIGURED_NEXT =
  'Fix the cause, then finish with `ticket ship`. Blocked on a human decision: `ticket block 7 "<question>"` (ticket 7).';
/** `stop.handoff` of `handoff.json` (`stop.rounds` 2), `{issue}` filled in with 7, `{rounds}` with 2. */
const CONFIGURED_HANDOFF =
  'Round 2 and still red: stop fixing. Park it: `ticket block 7 "<what each round tried>"` (ticket 7, 2 rounds).';

const claudeBlock = (reason) => `${JSON.stringify({ decision: "block", reason })}\n`;

/** Makes the copy a git repo: committed on `main`, `origin/main` at it, `bot/7-probe` checked out. */
function ticketRepo(dir) {
  initRepo(dir, [OWNER_MARKER]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  git(["switch", "-q", "-c", TICKET], dir);
}

/**
 * Runs `aletha hook stop <args>` from sources in `dir` with `stdin`, prints the transcript, and
 * fails the drive unless the exit code is `exit`, stdout equals `out` (a string) or matches it
 * (a RegExp), and stderr matches `err` when given. `env`: the hook's environment (default `ENV`).
 */
function expectHook({ label, args, dir, stdin, exit = 0, out, err, env = ENV }) {
  const result = spawnSync(process.execPath, [BIN, "hook", "stop", ...args], {
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env,
  });
  if (result.error) throw result.error;
  console.log(
    `## ${label}\n$ printf '${stdin}' | aletha hook stop ${args.join(" ")}   (cwd: temp copy)\n` +
      `${result.stdout}${result.stderr}exit ${result.status}`,
  );
  if (result.status !== exit) {
    throw new DriveFailure(`${label}: expected exit ${exit}, got ${result.status}`);
  }
  const matches = typeof out === "string" ? result.stdout === out : out.test(result.stdout);
  if (!matches) throw new DriveFailure(`${label}: unexpected stdout`);
  if (err !== undefined && !err.test(result.stderr)) {
    throw new DriveFailure(`${label}: unexpected stderr`);
  }
  console.log("ok\n");
}

/** A harness's stop input as its documentation shows it (`fixtures/hook/input/`), on one line. */
function documented(name, fields) {
  const input = JSON.parse(readFileSync(join(FIXTURES, "hook/input", name), "utf8"));
  return JSON.stringify({ ...input, ...fields });
}

/**
 * Cursor: a red gate gets a follow-up message; `loop_count` marks continuations, so a loop without
 * progress gets the hand-over at the third stop and is released at the fourth, and a new turn's
 * first stop (`loop_count` 0) restarts the count; `status: "aborted"` is never held and ends the
 * loop (state removed); `status: "error"` is gated; green allows.
 */
function driveCursor(dir) {
  const red = ["--harness", "cursor", "--config", "red.json"];
  const stop = (fields) => documented("cursor-stop.json", fields);
  const followup = `${JSON.stringify({ followup_message: RED_REASON })}\n`;
  const fresh = '{"session":"conv-123","hash":null,"blocks":1,"handoff":false}\n';
  for (const [label, loops, out] of [
    ["cursor: a red gate gets a follow-up message (loop_count 0)", 0, followup],
    ["cursor: loop_count 1 is a continuation with progress: blocked", 1, followup],
    ["cursor: the user interrupted; the next turn's first stop is fresh again", 0, followup],
  ]) {
    expectHook({ label, args: red, dir, stdin: stop({ loop_count: loops }), out });
  }
  expectState(dir, fresh, "cursor: loop_count 0 restarted the count (no hash)");
  for (const [label, loops, out] of [
    ["cursor: loop_count 1 blocks", 1, followup],
    [
      "cursor: loop_count 2, no progress: the hand-over round",
      2,
      `${JSON.stringify({ followup_message: HANDOFF_REASON })}\n`,
    ],
    ["cursor: loop_count 3, after the hand-over round: released", 3, "{}\n"],
  ]) {
    expectHook({ label, args: red, dir, stdin: stop({ loop_count: loops }), out });
  }
  expectState(dir, "(no state file)", "cursor: the release clears the state");
  expectHook({
    label: "cursor: a red gate blocks",
    args: red,
    dir,
    stdin: stop({}),
    out: followup,
  });
  expectHook({
    label: "cursor: the user aborted: allowed, the gate does not run",
    args: red,
    dir,
    stdin: stop({ status: "aborted", loop_count: 1 }),
    out: "{}\n",
  });
  expectState(dir, "(no state file)", "cursor: an aborted stop ends the loop: state removed");
  expectHook({
    label: 'cursor: status "error" is gated',
    args: red,
    dir,
    stdin: stop({ status: "error" }),
    out: followup,
  });
  expectHook({
    label: "cursor: a green gate allows",
    args: ["--harness", "cursor", "--config", "green.json"],
    dir,
    stdin: stop({ loop_count: 1 }),
    out: "{}\n",
  });
}

/** Codex: a red gate continues the turn; `stop_hook_active` marks continuations; JSON on allow. */
function driveCodex(dir) {
  const red = ["--harness", "codex", "--config", "red.json"];
  const stop = (active) => documented("codex-stop.json", { stop_hook_active: active });
  const block = `${JSON.stringify({ decision: "block", reason: RED_REASON })}\n`;
  expectHook({
    label: "codex: a red gate continues the turn",
    args: red,
    dir,
    stdin: stop(false),
    out: block,
  });
  expectState(
    dir,
    '{"session":"thr_123","hash":null,"blocks":1,"handoff":false}\n',
    "codex: session_id is recorded",
  );
  for (const [label, out] of [
    ["codex: continuation with progress: blocked", block],
    [
      "codex: no progress: the hand-over round",
      `${JSON.stringify({ decision: "block", reason: HANDOFF_REASON })}\n`,
    ],
    ["codex: after the hand-over round: released with {}", "{}\n"],
  ]) {
    expectHook({ label, args: red, dir, stdin: stop(true), out });
  }
  expectHook({
    label: "codex: a green gate allows with {}",
    args: ["--harness", "codex", "--config", "green.json"],
    dir,
    stdin: stop(false),
    out: "{}\n",
  });
}

function expectState(dir, expected, label) {
  const path = join(dir, STATE);
  const actual = existsSync(path) ? readFileSync(path, "utf8") : "(no state file)";
  console.log(`## ${label}\n$ cat ${STATE}\n${actual.trimEnd()}`);
  if (actual !== expected) throw new DriveFailure(`${label}: unexpected state`);
  console.log("ok\n");
}

/** Both harnesses block a red gate with the same reason; the fresh block is counted without a hash. */
function driveHarnesses(dir) {
  const args = ["--harness", "claude", "--config", "red.json"];
  expectHook({
    label: "claude: a red gate blocks",
    args,
    dir,
    stdin: FRESH,
    out: claudeBlock(RED_REASON),
  });
  expectState(
    dir,
    '{"session":null,"hash":null,"blocks":1,"handoff":false}\n',
    "a fresh block counts 1, no hash, not handed over",
  );
  expectHook({
    label: "omp: the same verdict in the extension's format",
    args: ["--harness", "omp", "--config", "red.json"],
    dir,
    stdin: FRESH,
    out: `${JSON.stringify({ block: true, reason: RED_REASON })}\n`,
  });
}

/**
 * Without progress, with and without `stop_hook_active`: block, block, the hand-over round,
 * release. A state saved by the guard before the hand-over round existed (no `handoff`) gets the
 * hand-over block, not a silent release.
 */
function driveRelease(dir) {
  const args = ["--harness", "claude", "--config", "red.json"];
  const block = claudeBlock(RED_REASON);
  const handOver = claudeBlock(HANDOFF_REASON);
  for (const [what, first, next] of [
    ["stop_hook_active", FRESH, ACTIVE],
    ["no stop_hook_active (a harness that does not send it)", "{}", "{}"],
  ]) {
    expectHook({ label: `${what}: first stop blocks`, args, dir, stdin: first, out: block });
    expectHook({ label: `${what}: continuation blocks`, args, dir, stdin: next, out: block });
    const label = `${what}: no progress: the hand-over round`;
    expectHook({ label, args, dir, stdin: next, out: handOver });
    expectHook({ label: `${what}: after it, released`, args, dir, stdin: next, out: "" });
    expectState(dir, "(no state file)", `${what}: the release clears the state`);
  }
  expectHook({ label: "a red block saves a hash", args, dir, stdin: FRESH, out: block });
  expectHook({ label: "and its continuation", args, dir, stdin: ACTIVE, out: block });
  const path = join(dir, STATE);
  const { session, hash, blocks } = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, `${JSON.stringify({ session, hash, blocks })}\n`);
  expectState(dir, readFileSync(path, "utf8"), "the state as the guard before #343 wrote it");
  const label = "a state without handoff, no progress: the hand-over round, not a release";
  expectHook({ label, args, dir, stdin: ACTIVE, out: handOver });
  expectHook({ label: "after it, released", args, dir, stdin: ACTIVE, out: "" });
}

/** A report that changes every run is progress each time: two blocks, the hand-over round, release. */
function driveRounds(dir) {
  const args = ["--harness", "claude", "--config", "changing.json"];
  const changing = String.raw`^\{"decision":"block","reason":"✖ changing\\n\\n✖ changing\\nrun 0\.\d+\\n`;
  const next = new RegExp(`${changing}[^]*\\\\n\\\\nFix the cause; [^"]*"\\}\\n$`);
  const handOver = new RegExp(
    `${changing}[^]*\\\\n\\\\nRound 3 and the gate is still red: stop fixing\\. Hand over to a human: [^"]*"\\}\\n$`,
  );
  for (const [label, out] of [
    ["changing report: block 1 of 3", next],
    ["changing report: block 2 of 3", next],
    ["changing report: block 3 of 3 is the hand-over round", handOver],
    ["after the hand-over round the next continuation is released", ""],
  ]) {
    expectHook({ label, args, dir, stdin: ACTIVE, out });
  }
}

/**
 * `handoff.json` (`red.json` plus `stop.rounds` 2 and `stop.handoff` with `{issue}` and
 * `{rounds}`): under every harness the second round is the hand-over, its reason ending with that
 * text, both filled in; the third stop goes.
 */
function driveHandoff(dir) {
  const reason = `${RED_REPORT}\n\n${CONFIGURED_HANDOFF}`;
  const cursor = (loops) => documented("cursor-stop.json", { loop_count: loops });
  const codex = (active) => documented("codex-stop.json", { stop_hook_active: active });
  const cases = [
    ["claude", FRESH, ACTIVE, claudeBlock(RED_REASON), claudeBlock(reason), ""],
    [
      "omp",
      FRESH,
      ACTIVE,
      `${JSON.stringify({ block: true, reason: RED_REASON })}\n`,
      `${JSON.stringify({ block: true, reason })}\n`,
      '{"block":false}\n',
    ],
    [
      "cursor",
      cursor(0),
      cursor(1),
      `${JSON.stringify({ followup_message: RED_REASON })}\n`,
      `${JSON.stringify({ followup_message: reason })}\n`,
      "{}\n",
    ],
    [
      "codex",
      codex(false),
      codex(true),
      `${JSON.stringify({ decision: "block", reason: RED_REASON })}\n`,
      `${JSON.stringify({ decision: "block", reason })}\n`,
      "{}\n",
    ],
  ];
  for (const [harness, fresh, active, block, handOver, allow] of cases) {
    const args = ["--harness", harness, "--config", "handoff.json"];
    expectHook({ label: `${harness}: round 1 of 2 blocks`, args, dir, stdin: fresh, out: block });
    const label = `${harness}: round 2 of 2 ends with stop.handoff, {issue} 7, {rounds} 2`;
    expectHook({ label, args, dir, stdin: active, out: handOver });
    expectHook({ label: `${harness}: then released`, args, dir, stdin: active, out: allow });
  }
}

/** A green gate allows and clears the state; the marker and other branches allow a red gate. */
function driveAllow(dir) {
  const red = ["--config", "red.json"];
  expectHook({
    label: "a red block saves state",
    args: ["--harness", "claude", ...red],
    dir,
    stdin: FRESH,
    out: claudeBlock(RED_REASON),
  });
  const green = ["--config", "green.json"];
  expectHook({
    label: "claude: a green gate allows",
    args: ["--harness", "claude", ...green],
    dir,
    stdin: ACTIVE,
    out: "",
  });
  expectState(dir, "(no state file)", "a green gate clears the state");
  expectHook({
    label: "omp: a green gate allows",
    args: ["--harness", "omp", ...green],
    dir,
    stdin: FRESH,
    out: '{"block":false}\n',
  });
  mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
  writeFileSync(join(dir, ".aletha/.cache/blocked-7"), "");
  expectHook({
    label: "the blocked-7 marker lets ticket 7 stop on a red gate",
    args: ["--harness", "claude", ...red],
    dir,
    stdin: FRESH,
    out: "",
  });
  rmSync(join(dir, ".aletha/.cache/blocked-7"));
  // This repo's own ticket prefix: a ticket branch here, none under the fixture's policy.
  const ours = JSON.parse(readFileSync(join(ROOT, ".aletha/policy.json"), "utf8")).branchPrefix;
  for (const branch of ["scratch", `${ours}7-probe`]) {
    git(["switch", "-q", "-c", branch], dir);
    expectHook({
      label: `branch ${branch} is no ticket branch under prefix bot/: allowed`,
      args: ["--harness", "claude", ...red],
      dir,
      stdin: FRESH,
      out: "",
    });
  }
  git(["checkout", "-q", "--detach", TICKET], dir);
  expectHook({
    label: "a detached HEAD (at the ticket branch's commit) is no ticket branch: allowed",
    args: ["--harness", "claude", ...red],
    dir,
    stdin: FRESH,
    out: "",
  });
  git(["switch", "-q", TICKET], dir);
}

/** A refused gate and an unusable policy block with their messages; a bad --harness is a usage error. */
function driveFailures(dir) {
  expectHook({
    label: "a gate config that does not exist blocks with the refusal",
    args: ["--harness", "claude", "--config", "nope.json"],
    dir,
    stdin: FRESH,
    out: claudeBlock(`gate: no config at nope.json; create it or pass --config\n\n${NEXT}`),
  });
  const policyPath = join(dir, ".aletha/policy.json");
  const policy = JSON.parse(readFileSync(policyPath, "utf8"));
  delete policy.branchPrefix;
  writeFileSync(policyPath, JSON.stringify(policy));
  expectHook({
    label: "a policy without branchPrefix blocks: no branch is known to be safe",
    args: ["--harness", "claude", "--config", "green.json"],
    dir,
    stdin: FRESH,
    out: /^\{"decision":"block","reason":"hook stop: \.aletha\/policy\.json cannot be used:\\n {2}branchPrefix: [^"]+\\n\\nA policy that cannot be read keeps the stop gate closed/,
  });
  expectHook({
    label: "an unknown --harness is a usage error naming all four",
    args: ["--harness", "nope"],
    dir,
    stdin: FRESH,
    exit: 1,
    out: "",
    err: /Allowed choices are claude, omp, cursor, codex\./,
  });
}

/**
 * `next.json` (`red.json` plus `stop.next` with `{issue}` twice): every harness's reason ends with
 * that text, issue 7 filled in; `red.json`, without `stop`, keeps today's next step.
 */
function driveNext(dir) {
  const reason = `${RED_REPORT}\n\n${CONFIGURED_NEXT}`;
  const cases = [
    ["claude", FRESH, claudeBlock(reason)],
    ["omp", FRESH, `${JSON.stringify({ block: true, reason })}\n`],
    [
      "cursor",
      documented("cursor-stop.json", { loop_count: 0 }),
      `${JSON.stringify({ followup_message: reason })}\n`,
    ],
    [
      "codex",
      documented("codex-stop.json", { stop_hook_active: false }),
      `${JSON.stringify({ decision: "block", reason })}\n`,
    ],
  ];
  for (const [harness, stdin, out] of cases) {
    rmSync(join(dir, STATE), { force: true });
    expectHook({
      label: `${harness}: the config's stop.next ends the reason, {issue} filled in with 7`,
      args: ["--harness", harness, "--config", "next.json"],
      dir,
      stdin,
      out,
    });
  }
  rmSync(join(dir, STATE), { force: true });
  expectHook({
    label: "claude: a config without stop keeps today's next step",
    args: ["--harness", "claude", "--config", "red.json"],
    dir,
    stdin: FRESH,
    out: claudeBlock(RED_REASON),
  });
}

/**
 * `skip.json` (`red.json` plus `waits`, which never ends, and `stop.skip` naming `always-red` and
 * `waits`): neither runs, so the stop goes; `skip-unknown.json` names a check it does not have,
 * which the gate refuses.
 */
function driveSkip(dir) {
  expectHook({
    label: "stop.skip leaves the red always-red and the hanging waits out: green, allowed",
    args: ["--harness", "claude", "--config", "skip.json"],
    dir,
    stdin: FRESH,
    out: "",
  });
  expectHook({
    label: "stop.skip naming no check: blocked with the gate's refusal",
    args: ["--harness", "claude", "--config", "skip-unknown.json"],
    dir,
    stdin: FRESH,
    out: /^\{"decision":"block","reason":"gate config invalid: skip-unknown\.json\\n {2}stop\.skip\.0: no check has the id \\"nope\\"\\n\\nFix the cause; /,
  });
}

/**
 * `cut-off.json` (budget 5 s; `waits` waits for a file that never appears): nothing that finished
 * is red, so the stop goes with the unfinished checks named on stderr and the loop guard's state
 * as it was. `red-cut-off.json`: a check finished red before the budget ran out, so it blocks.
 */
function driveBudget(dir) {
  const counted = '{"session":null,"hash":null,"blocks":1,"handoff":false}\n';
  const red = ["--harness", "claude", "--config", "red.json"];
  expectHook({
    label: "a red block counts 1",
    args: red,
    dir,
    stdin: FRESH,
    out: claudeBlock(RED_REASON),
  });
  const unfinished =
    /^hook stop: the gate's budget ended before waits, after finished and no check that finished is red, so the stop goes through without a verdict on them; leave them to the gate before the merge\. The loop guard's count is unchanged\.\n$/;
  for (const [harness, out] of [
    ["claude", ""],
    ["omp", '{"block":false}\n'],
  ]) {
    expectHook({
      label: `${harness}: budget cut off, nothing finished red: allowed, waits and after named on stderr`,
      args: ["--harness", harness, "--config", "cut-off.json"],
      dir,
      stdin: ACTIVE,
      out,
      err: unfinished,
    });
  }
  expectState(dir, counted, "a cut-off stop leaves the loop guard's state as it was");
  rmSync(join(dir, STATE));
  expectHook({
    label: "budget cut off after red-first finished red: blocked",
    args: ["--harness", "claude", "--config", "red-cut-off.json"],
    dir,
    stdin: FRESH,
    out: /^\{"decision":"block","reason":"✖ red-first\\n✖ waits\\n\\n✖ red-first\\nred on purpose\\nfix: make it green\\n\\n✖ waits\\ntimed out after the gate's budget of 5 s\\n/,
  });
  expectState(dir, counted, "that block counts as round 1");
}

/** The usage file of issue 7 in the ticket's bundle (#635). */
const USAGE = ".aletha/evidence/7/usage.jsonl";

/** Prints the usage file's lines and fails unless there are `count` and the last names `model`. */
function expectUsage(dir, count, label) {
  const path = join(dir, USAGE);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lines = text.split("\n").filter(Boolean);
  console.log(`## ${label}\n$ cat ${USAGE}\n${text.trimEnd() || "(no usage file)"}`);
  const last = lines.length === 0 ? null : JSON.parse(lines.at(-1));
  if (lines.length !== count || last?.models?.[0]?.model !== "claude-opus-5-5") {
    throw new DriveFailure(`${label}: expected ${count} line(s), the last for claude-opus-5-5`);
  }
  console.log("ok\n");
}

/**
 * A stop on the ticket branch records the session's token usage from Claude Code's transcript in
 * the bundle, whatever the verdict; a stop with the same totals adds no line.
 */
function driveUsage(dir) {
  copyFileSync(join(FIXTURES, "usage/claude-transcript.jsonl"), join(dir, "transcript.jsonl"));
  const stdin =
    '{"session_id":"s-claude","transcript_path":"transcript.jsonl","stop_hook_active":false}';
  const args = ["--harness", "claude", "--config", "green.json"];
  expectHook({ label: "claude: a green stop on the ticket branch", args, dir, stdin, out: "" });
  expectUsage(dir, 1, "the session's tokens per model are in the bundle's usage.jsonl");
  expectHook({ label: "claude: the same session stops again", args, dir, stdin, out: "" });
  expectUsage(dir, 1, "the same totals add no line");
}

/** The rounds file of issue 7 in the ticket's bundle (#865). */
const ROUNDS = ".aletha/evidence/7/rounds.jsonl";

/**
 * #865: a red and a green stop on the ticket branch each append their line to the bundle's
 * `rounds.jsonl`, the red one naming `always-red`; a stop with the blocked marker adds none.
 */
function driveRoundsFile(dir) {
  const stdin = '{"session_id":"s-rounds","stop_hook_active":false}';
  const red = ["--harness", "claude", "--config", "red.json"];
  expectHook({ label: "claude: a red stop", args: red, dir, stdin, out: claudeBlock(RED_REASON) });
  const green = ["--harness", "claude", "--config", "green.json"];
  expectHook({ label: "claude: a green stop", args: green, dir, stdin, out: "" });
  writeFileSync(join(dir, ".aletha/.cache/blocked-7"), "");
  expectHook({ label: "claude: a stop with the blocked marker", args: red, dir, stdin, out: "" });
  if (!existsSync(join(dir, ROUNDS))) throw new DriveFailure(`${ROUNDS}: no file was written`);
  const text = readFileSync(join(dir, ROUNDS), "utf8");
  console.log(
    `## each gated stop is a line of the bundle's rounds.jsonl\n$ cat ${ROUNDS}\n${text}`,
  );
  const lines = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const { source, session, verdict, red: checks } = JSON.parse(line);
      return `${source} ${session} ${verdict} [${checks.join(",")}]`;
    });
  const expected = ["stop s-rounds red [always-red]", "stop s-rounds green []"];
  if (JSON.stringify(lines) !== JSON.stringify(expected)) {
    throw new DriveFailure(`rounds.jsonl: expected ${expected.join("; ")}`);
  }
  console.log("ok\n");
}

const SESSIONS = ".aletha/.cache/sessions";

/**
 * Runs `aletha hook start <args>` from sources in `dir` with `stdin`, prints the transcript, and
 * fails the drive unless it exits 0 with empty stdout and stderr equal to `err`.
 */
function expectStart({ label, args, dir, stdin, err = "" }) {
  const result = spawnSync(process.execPath, [BIN, "hook", "start", ...args], {
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  console.log(
    `## ${label}\n$ printf '${stdin}' | aletha hook start ${args.join(" ")}   (cwd: temp copy)\n` +
      `${result.stdout}${result.stderr}exit ${result.status}`,
  );
  if (result.status !== 0 || result.stdout !== "" || result.stderr !== err) {
    throw new DriveFailure(
      `${label}: expected exit 0, empty stdout and stderr ${JSON.stringify(err)}`,
    );
  }
  console.log("ok\n");
}

/** Prints the session records under `dir` and returns them by file name. */
function showRecords(dir, label) {
  const folder = join(dir, SESSIONS);
  const names = existsSync(folder) ? readdirSync(folder).sort() : [];
  const records = Object.fromEntries(
    names.map((name) => [name, readFileSync(join(folder, name), "utf8")]),
  );
  const shown = names.map((name) => `${SESSIONS}/${name}\n${records[name].trimEnd()}`);
  console.log(`## ${label}\n$ cat ${SESSIONS}/*\n${shown.join("\n") || "(no records)"}\n`);
  return records;
}

/**
 * `aletha hook start` (#731): Claude Code's `SessionStart` writes the session's record with the
 * work tree's fingerprint; the same session started again after an edit (`resume`) keeps it; no
 * session id, and a directory outside a git work tree, record nothing and say why on stderr.
 */
function driveStart(dir) {
  const args = ["--harness", "claude"];
  const stdin = (source) =>
    `{"session_id":"s-start","source":"${source}","hook_event_name":"SessionStart"}`;
  const file = `${createHash("sha256").update("s-start").digest("hex")}.json`;
  expectStart({
    label: "hook start: a new session's first start",
    args,
    dir,
    stdin: stdin("startup"),
  });
  const first = showRecords(dir, "hook start: the session's record")[file];
  const record = JSON.parse(first ?? "null");
  if (record?.session !== "s-start" || !/^[0-9a-f]{64}$/.test(record.fingerprint ?? "")) {
    throw new DriveFailure("hook start: no record of s-start with a 64-hex fingerprint");
  }
  appendFileSync(join(dir, "red.json"), "\n");
  expectStart({
    label: "hook start: the session resumes after an edit",
    args,
    dir,
    stdin: stdin("resume"),
  });
  expectStart({
    label: "hook start: omp switches back to the session",
    args: ["--harness", "omp"],
    dir,
    stdin: '{"session_id":"s-start"}',
  });
  const kept = showRecords(dir, "hook start: the first record is kept");
  if (Object.keys(kept).length !== 1 || kept[file] !== first) {
    throw new DriveFailure("hook start: the first record was not kept");
  }
  expectStart({
    label: "hook start: stdin without a session id",
    args,
    dir,
    stdin: "{}",
    err: "hook start: stdin names no session_id; nothing recorded\n",
  });
  expectStart({
    label: "hook start: outside a git work tree",
    args,
    dir: makeTempDir(),
    stdin: stdin("startup"),
    err: "hook start: the working directory is not in a git work tree; nothing recorded\n",
  });
  if (Object.keys(showRecords(dir, "hook start: still one record")).length !== 1) {
    throw new DriveFailure("hook start: a start without a session id wrote a record");
  }
}

const UNTOUCHED =
  /^hook stop: this session changed nothing in the work tree since it started, so the gate of #7 is left to the session working on it; the stop goes through\.\n$/;

/**
 * #732: a session recorded by `aletha hook start` that changed nothing stops on the red ticket
 * branch with the note on stderr, the gate not run and the loop guard's state of the working
 * session left as it was; once it writes a file, its next stop is gated as before.
 */
function driveUntouched(dir) {
  const red = ["--harness", "claude", "--config", "red.json"];
  const stdin = '{"session_id":"s-asker","stop_hook_active":false}';
  expectHook({
    label: "the working session: red, blocked",
    args: red,
    dir,
    stdin: FRESH,
    out: claudeBlock(RED_REASON),
  });
  const worker = readFileSync(join(dir, STATE), "utf8");
  expectStart({
    label: "hook start: a second session starts",
    args: ["--harness", "claude"],
    dir,
    stdin,
  });
  for (const [harness, out] of [
    ["claude", ""],
    ["omp", '{"block":false}\n'],
  ]) {
    expectHook({
      label: `${harness}: it stops without a change on the red ticket branch: allowed, the gate not run`,
      args: ["--harness", harness, "--config", "red.json"],
      dir,
      stdin,
      out,
      err: UNTOUCHED,
    });
  }
  expectState(dir, worker, "the working session's state is left byte for byte");
  writeFileSync(join(dir, "made.txt"), "new\n");
  expectHook({
    label: "after it wrote a file, the same session is gated: blocked",
    args: red,
    dir,
    stdin,
    out: claudeBlock(RED_REASON),
  });
}

/** `git status --porcelain` of `dir` is empty: the hook wrote nothing into the work tree. */
function expectClean(dir, label) {
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
  });
  if (status.status !== 0 || status.stdout !== "") {
    throw new DriveFailure(`${label}: the work tree changed: ${status.stdout}${status.stderr}`);
  }
  console.log("git status --porcelain: empty\nok\n");
}

/**
 * `--local` (local mode): the fixture as a work tree without Aletha files, its `.aletha/` (policy
 * with `base: refs/heads/main`, `red.json` as the gate config) in the local folder that
 * `aletha local path` names under a temp `ALETHA_HOME`. The base branch is let through; on the
 * ticket branch claude and omp block with the report and the marker's path in the local folder,
 * the state is saved there, and the marker there lets the session end; `--config` with `--local`
 * is a usage error. Silent (allow, nothing on stderr): outside git, in a work tree with tracked
 * Aletha files (which blocks without `--local`), in a repository without a local folder. The work
 * tree stays clean throughout.
 */
function driveLocal(dir) {
  const env = { ...ENV, ALETHA_HOME: join(makeTempDir(), "home") };
  const away = join(makeTempDir(), "aletha");
  cpSync(join(dir, ".aletha"), away, { recursive: true });
  rmSync(join(dir, ".aletha"), { recursive: true });
  initRepo(dir, [OWNER_MARKER]);
  const named = spawnSync(process.execPath, [BIN, "local", "path"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  const folder = named.stderr.match(/no local folder \((.+)\);/)?.[1];
  if (folder === undefined) throw new DriveFailure(`aletha local path: ${named.stderr}`);
  cpSync(away, join(folder, ".aletha"), { recursive: true });
  const policyPath = join(folder, ".aletha/policy.json");
  const policy = JSON.parse(readFileSync(policyPath, "utf8"));
  writeFileSync(policyPath, JSON.stringify({ ...policy, base: "refs/heads/main" }));
  copyFileSync(join(dir, "red.json"), join(folder, ".aletha/gate.json"));
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  console.log(`local folder: ${folder}\n`);

  const local = { dir, stdin: FRESH, env };
  expectHook({
    ...local,
    label: "--local, main (no ticket branch): the session may stop",
    args: ["--harness", "claude", "--local"],
    out: "",
    err: /^$/,
  });
  git(["switch", "-q", "-c", TICKET], dir);
  const marker = join(folder, ".aletha/.cache/blocked-7");
  const reason =
    `${RED_REPORT}\n\nFix the cause; the session can end once the gate is green. Blocked on a ` +
    `human decision: record it as your workflow says (\`${marker}\` lets the session stop).`;
  expectHook({
    ...local,
    label: "--local, ticket branch: claude blocks the red row of the local folder's gate config",
    args: ["--harness", "claude", "--local"],
    out: claudeBlock(reason),
  });
  expectState(
    folder,
    '{"session":null,"hash":null,"blocks":1,"handoff":false}\n',
    "--local: the state is saved in the local folder",
  );
  expectHook({
    ...local,
    label: "--local, ticket branch: omp blocks in the extension's format",
    args: ["--harness", "omp", "--local"],
    out: `${JSON.stringify({ block: true, reason })}\n`,
  });
  writeFileSync(marker, "");
  expectHook({
    ...local,
    label: "--local: the marker in the local folder lets the session stop",
    args: ["--harness", "claude", "--local"],
    out: "",
    err: /^$/,
  });
  expectClean(dir, "--local in the repository with a local folder");
  expectHook({
    ...local,
    label: "--local with --config is a usage error",
    args: ["--harness", "claude", "--local", "--config", "red.json"],
    exit: 1,
    out: "",
    err: /option '--local' cannot be used with option '--config <path>'/,
  });

  const outside = makeTempDir();
  expectHook({
    ...local,
    dir: outside,
    label: "--local outside a git work tree: silent",
    args: ["--harness", "claude", "--local"],
    out: "",
    err: /^$/,
  });
  if (readdirSync(outside).join(",") !== OWNER_MARKER) {
    throw new DriveFailure("--local wrote outside git");
  }

  const bare = makeTempDir();
  writeFileSync(join(bare, "README.md"), "app\n");
  initRepo(bare, []);
  git(["add", "-A"], bare);
  git(["commit", "-q", "-m", "base"], bare);
  git(["switch", "-q", "-c", TICKET], bare);
  expectHook({
    ...local,
    dir: bare,
    label: "--local in a repository without a local folder: silent on a ticket branch",
    args: ["--harness", "codex", "--local"],
    out: "{}\n",
    err: /^$/,
  });
  expectClean(bare, "--local without a local folder");
}

/**
 * `stop.reflect` (#1206): a green session of 61 minutes gets one follow-up about the `correct`
 * skill and may end at the next stop and at every one after; a session of a minute, a red gate and
 * a config without the key get none.
 */
function driveReflect(dir) {
  const config = JSON.parse(readFileSync(join(dir, "green.json"), "utf8"));
  const reflect = { ...config, stop: { ...config.stop, reflect: { afterMinutes: 60 } } };
  writeFileSync(join(dir, "reflect.json"), JSON.stringify(reflect));
  const session = (id, active = false) =>
    JSON.stringify({ session_id: id, stop_hook_active: active });
  const start = (id, minutes) => {
    expectStart({
      label: `the start of ${id}`,
      args: ["--harness", "claude"],
      dir,
      stdin: session(id),
    });
    const hash = createHash("sha256").update(id).digest("hex");
    const began = new Date(Date.now() - minutes * 60_000);
    utimesSync(join(dir, `.aletha/.cache/sessions/${hash}.json`), began, began);
    console.log(`## the record of ${id} is now ${String(minutes)} minutes old\n`);
  };
  start("s-long", 61);
  start("s-short", 1);
  appendFileSync(join(dir, "red.json"), "\n");
  const stop = (label, name, stdin, out) => {
    const args = ["--harness", "claude", "--config", name];
    expectHook({ label: `reflect: ${label}`, args, dir, stdin, out });
  };
  const asked =
    /^\{"decision":"block","reason":"The gate is green and nothing is wrong\. This session is 61 minutes old, .*`correct` skill.*You are asked only once\."\}\n$/;
  stop("without the key a long green session is not asked", "green.json", session("s-long"), "");
  stop("a short green session is not asked", "reflect.json", session("s-short"), "");
  // Red first, while the session still could be asked: the red block, and no question used up.
  const red = JSON.parse(readFileSync(join(dir, "red.json"), "utf8"));
  const redToo = { ...red, stop: { ...red.stop, reflect: { afterMinutes: 60 } } };
  writeFileSync(join(dir, "reflect-red.json"), JSON.stringify(redToo));
  const block = claudeBlock(RED_REASON);
  stop("a long red session gets the red gate alone", "reflect-red.json", session("s-long"), block);
  stop("a long green session is asked once", "reflect.json", session("s-long"), asked);
  stop("its next stop is let through", "reflect.json", session("s-long", true), "");
  stop("a later stop is not asked again", "reflect.json", session("s-long"), "");
}

/** `--local` in a work tree with tracked Aletha files: silent, where the hook without it blocks. */
function driveLocalTracked(dir) {
  const env = { ...ENV, ALETHA_HOME: join(makeTempDir(), "home") };
  copyFileSync(join(dir, "red.json"), join(dir, ".aletha/gate.json"));
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "gate config"], dir);
  expectHook({
    dir,
    env,
    stdin: FRESH,
    label: "tracked Aletha files, without --local: the red gate blocks",
    args: ["--harness", "claude"],
    out: claudeBlock(RED_REASON),
  });
  // What the blocked stop wrote (state, rounds) is committed: the silent run must add nothing.
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "after the block"], dir);
  expectHook({
    dir,
    env,
    stdin: FRESH,
    label: "tracked Aletha files, with --local: silent, the project-level hook gates them",
    args: ["--harness", "cursor", "--local"],
    out: "{}\n",
    err: /^$/,
  });
  expectClean(dir, "--local in a work tree with tracked Aletha files");
}

export default function drive() {
  const steps = [driveHarnesses, driveRelease, driveRounds, driveAllow, driveFailures, driveNext];
  const more = [driveHandoff, driveCursor, driveCodex, driveSkip, driveBudget, driveUsage];
  const last = [driveRoundsFile, driveStart, driveUntouched, driveReflect, driveLocalTracked];
  for (const step of [...steps, ...more, ...last]) {
    withFixtures([REPO], (dir) => {
      ticketRepo(dir);
      step(dir);
    });
  }
  withFixtures([REPO], driveLocal);
}
