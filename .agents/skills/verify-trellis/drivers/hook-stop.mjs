// Driver of features/hook-stop.md: `trellis hook stop`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "hook/repo/.trellis/policy.json",
  "hook/repo/red.json",
  "hook/repo/green.json",
  "hook/repo/changing.json",
  "hook/repo/next.json",
  "hook/input/cursor-stop.json",
  "hook/input/codex-stop.json",
];

const REPO = "hook/repo";
/** A ticket branch under the fixture policy's prefix `bot/`, issue 7. */
const TICKET = "bot/7-probe";
const STATE = ".trellis/.cache/stop-state.json";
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
  "record it as your workflow says (`.trellis/.cache/blocked-7` lets the session stop).";
const RED_REASON = `${RED_REPORT}\n\n${NEXT}`;
/** `stop.next` of `next.json`, its two `{issue}` filled in with 7. */
const CONFIGURED_NEXT =
  'Fix the cause, then finish with `ticket ship`. Blocked on a human decision: `ticket block 7 "<question>"` (ticket 7).';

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
 * Runs `trellis hook stop <args>` from sources in `dir` with `stdin`, prints the transcript, and
 * fails the drive unless the exit code is `exit`, stdout equals `out` (a string) or matches it
 * (a RegExp), and stderr matches `err` when given.
 */
function expectHook({ label, args, dir, stdin, exit = 0, out, err }) {
  const result = spawnSync(process.execPath, [BIN, "hook", "stop", ...args], {
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  console.log(
    `## ${label}\n$ printf '${stdin}' | trellis hook stop ${args.join(" ")}   (cwd: temp copy)\n` +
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
 * Cursor: a red gate gets a follow-up message; `loop_count` marks continuations, so the third stop
 * of a loop without progress is released and a new turn's first stop (`loop_count` 0) restarts the
 * count; `status: "aborted"` is never held and ends the loop (state removed); `status: "error"` is
 * gated; green allows.
 */
function driveCursor(dir) {
  const red = ["--harness", "cursor", "--config", "red.json"];
  const stop = (fields) => documented("cursor-stop.json", fields);
  const followup = `${JSON.stringify({ followup_message: RED_REASON })}\n`;
  const fresh = '{"session":"conv-123","hash":null,"blocks":1}\n';
  for (const [label, loops, out] of [
    ["cursor: a red gate gets a follow-up message (loop_count 0)", 0, followup],
    ["cursor: loop_count 1 is a continuation with progress: blocked", 1, followup],
    ["cursor: the user interrupted; the next turn's first stop is fresh again", 0, followup],
  ]) {
    expectHook({ label, args: red, dir, stdin: stop({ loop_count: loops }), out });
  }
  expectState(dir, fresh, "cursor: loop_count 0 restarted the count (no hash)");
  expectHook({
    label: "cursor: loop_count 1 blocks",
    args: red,
    dir,
    stdin: stop({ loop_count: 1 }),
    out: followup,
  });
  expectHook({
    label: "cursor: loop_count 2, no progress: released",
    args: red,
    dir,
    stdin: stop({ loop_count: 2 }),
    out: "{}\n",
  });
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
    '{"session":"thr_123","hash":null,"blocks":1}\n',
    "codex: session_id is recorded",
  );
  expectHook({
    label: "codex: continuation with progress: blocked",
    args: red,
    dir,
    stdin: stop(true),
    out: block,
  });
  expectHook({
    label: "codex: no progress: released with {}",
    args: red,
    dir,
    stdin: stop(true),
    out: "{}\n",
  });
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
  expectState(dir, '{"session":null,"hash":null,"blocks":1}\n', "a fresh block counts 1, no hash");
  expectHook({
    label: "omp: the same verdict in the extension's format",
    args: ["--harness", "omp", "--config", "red.json"],
    dir,
    stdin: FRESH,
    out: `${JSON.stringify({ block: true, reason: RED_REASON })}\n`,
  });
}

/** Two continuations without progress release the session, with and without `stop_hook_active`. */
function driveRelease(dir) {
  const args = ["--harness", "claude", "--config", "red.json"];
  const block = claudeBlock(RED_REASON);
  for (const [what, first, next] of [
    ["stop_hook_active", FRESH, ACTIVE],
    ["no stop_hook_active (a harness that does not send it)", "{}", "{}"],
  ]) {
    expectHook({ label: `${what}: first stop blocks`, args, dir, stdin: first, out: block });
    expectHook({ label: `${what}: continuation blocks`, args, dir, stdin: next, out: block });
    expectHook({ label: `${what}: no progress, released`, args, dir, stdin: next, out: "" });
    expectState(dir, "(no state file)", `${what}: the release clears the state`);
  }
}

/** A report that changes every run is progress each time, until the cap of 8 blocks in a row. */
function driveCap(dir) {
  const args = ["--harness", "claude", "--config", "changing.json"];
  const changing = /^\{"decision":"block","reason":"✖ changing\\n\\n✖ changing\\nrun 0\.\d+\\n/;
  for (let n = 1; n <= 8; n++) {
    expectHook({
      label: `changing report: block ${n} of 8`,
      args,
      dir,
      stdin: ACTIVE,
      out: changing,
    });
  }
  expectHook({
    label: "after 8 blocks in a row the next continuation is released",
    args,
    dir,
    stdin: ACTIVE,
    out: "",
  });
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
  mkdirSync(join(dir, ".trellis/.cache"), { recursive: true });
  writeFileSync(join(dir, ".trellis/.cache/blocked-7"), "");
  expectHook({
    label: "the blocked-7 marker lets ticket 7 stop on a red gate",
    args: ["--harness", "claude", ...red],
    dir,
    stdin: FRESH,
    out: "",
  });
  rmSync(join(dir, ".trellis/.cache/blocked-7"));
  // This repo's own ticket prefix: a ticket branch here, none under the fixture's policy.
  const ours = JSON.parse(readFileSync(join(ROOT, ".trellis/policy.json"), "utf8")).branchPrefix;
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
  const policyPath = join(dir, ".trellis/policy.json");
  const policy = JSON.parse(readFileSync(policyPath, "utf8"));
  delete policy.branchPrefix;
  writeFileSync(policyPath, JSON.stringify(policy));
  expectHook({
    label: "a policy without branchPrefix blocks: no branch is known to be safe",
    args: ["--harness", "claude", "--config", "green.json"],
    dir,
    stdin: FRESH,
    out: /^\{"decision":"block","reason":"hook stop: \.trellis\/policy\.json cannot be used:\\n {2}branchPrefix: [^"]+\\n\\nA policy that cannot be read keeps the stop gate closed/,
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

export default function drive() {
  const steps = [driveHarnesses, driveRelease, driveCap, driveAllow, driveFailures, driveNext];
  for (const step of [...steps, driveCursor, driveCodex]) {
    withFixtures([REPO], (dir) => {
      ticketRepo(dir);
      step(dir);
    });
  }
}
