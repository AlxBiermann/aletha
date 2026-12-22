// Driver of features/correct-session.md: `aletha correct session`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { parseTranscriptSession } from "../../../../packages/core/src/index.ts";
import { BIN, DriveFailure, ENV, FIXTURES, makeTempDir } from "../scripts/drive.mjs";

const FOLDER = "corrections/sessions";
export const fixtures = ["claude", "omp", "codex", "codex-legacy", "codex-subagent"].map(
  (name) => `${FOLDER}/${name}.jsonl`,
);

const CACHE = ".aletha/.cache/corrections";
/** A token's shape, put together here so that no file of this repository holds one. */
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const HARNESSES = {
  claude: {
    id: "claude-session-1",
    file: ".claude/projects/-work/claude-session-1.jsonl",
    turns: [
      ["human", "Add a retry to the upload."],
      ["agent", "The upload retries three times.\n\nTests pass."],
      ["human", "No, never retry a failed payment."],
      ["agent", "Payments are left out now."],
      ["human", "Thanks, the key is [redacted] for the test."],
    ],
  },
  omp: {
    id: "0199aaaa-0000-7000-8000-00000000omp1",
    file: join(
      ".omp",
      "agent",
      "sessions/-work/2026-12-02_0199aaaa-0000-7000-8000-00000000omp1.jsonl",
    ),
    turns: [
      ["human", "Rename the flag to --quiet."],
      ["agent", "Renamed in four files."],
      ["human", "You missed the docs again."],
      ["agent", "The docs are renamed too."],
    ],
  },
  codex: {
    id: "0199bbbb-0000-7000-8000-00000000cdx1",
    file: ".codex/sessions/2026/12/03/rollout-2026-12-03T08-00-00-0199bbbb-0000-7000-8000-00000000cdx1.jsonl",
    turns: [
      ["human", "Sort the list by date."],
      ["agent", "The list is sorted by date."],
      ["human", "Newest first, as I said."],
      ["agent", "Newest first now."],
    ],
  },
};

/** A home folder of synthetic sessions that ran in `<home>/work`, a repository without a file. */
function machine() {
  const home = realpathSync(makeTempDir());
  const cwd = join(home, "work");
  const put = (path, text) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  const store = (harness, fixture = harness, ran = cwd) => {
    const text = readFileSync(join(FIXTURES, FOLDER, `${fixture}.jsonl`), "utf8");
    put(HARNESSES[harness].file, text.replaceAll("<WORKTREE>", ran).replaceAll("<TOKEN>", TOKEN));
  };
  put("work/.gitignore", ".aletha/.cache/\n");
  // No CI, gate or proof variable: the command refuses in each of them.
  const env = { PATH: ENV.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", NO_COLOR: "1" };
  initScratchGit({ cwd, env, quiet: true });
  return { home, cwd, env, store };
}

/** Runs the real CLI in the work tree of `at`; prints the transcript without the temp path. */
function session(label, { home, cwd, env }, ...args) {
  const run = spawnSync(process.execPath, [BIN, "correct", "session", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  const shown = `${run.stdout}${run.stderr}`;
  console.log(
    `## ${label}\n$ aletha correct session ${args.join(" ")}\n${shown}exit ${run.status}\n`.replaceAll(
      home,
      "<home>",
    ),
  );
  return { code: run.status, out: run.stdout, err: run.stderr };
}

function same(label, actual, expected) {
  if (isDeepStrictEqual(actual, expected)) return;
  throw new DriveFailure(
    `${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
  );
}

const argsFor = (harness, out = `${harness}.json`) => [
  "--opt-in",
  "--harness",
  harness,
  "--session",
  HARNESSES[harness].id,
  "--out",
  out,
];

function driveHarness(harness, fixture = harness) {
  const at = machine();
  at.store(harness, fixture);
  const { code, out } = session(
    `a ${fixture} session becomes a normalized one`,
    at,
    ...argsFor(harness),
  );
  same(`${harness}: exit`, code, 0);
  const file = join(at.cwd, CACHE, `${harness}.json`);
  const json = readFileSync(file, "utf8");
  const parsed = parseTranscriptSession(json);
  same(
    `${harness}: the turns the session parser reads`,
    parsed.turns.map(({ role, text }) => [role, text]),
    HARNESSES[harness].turns,
  );
  same(`${harness}: owner-only`, statSync(file).mode & 0o777, 0o600);
  const leaked = [HARNESSES[harness].id, at.home, TOKEN, "synthetic"].filter((text) =>
    (json + out).includes(text),
  );
  same(`${harness}: native id, path, secret or harness text in the file or the output`, leaked, []);
  console.log(`${json}ok: accepted by the session parser, chmod 600\n`);
  const again = session("a file is never replaced", at, ...argsFor(harness));
  same("second run", [again.code, readFileSync(file, "utf8")], [1, json]);
}

function driveRefusals() {
  const cases = [
    [
      "without --opt-in",
      "required option '--opt-in'",
      (at) => at.store("omp"),
      argsFor("omp").slice(1),
    ],
    [
      "a session of another work tree",
      "did not run in this work tree",
      (at) => at.store("omp", "omp", at.home),
      argsFor("omp"),
    ],
    [
      "a subagent's session",
      "holds no turn a person typed",
      (at) => at.store("codex", "codex-subagent"),
      argsFor("codex"),
    ],
    [
      "Cursor",
      "Cursor's sessions are not read",
      () => {},
      ["--opt-in", "--harness", "cursor", "--session", "x", "--out", "x.json"],
    ],
  ];
  for (const [name, why, prepare, args] of cases) {
    const at = machine();
    prepare(at);
    const { code, out, err } = session(`${name} is refused`, at, ...args);
    same(
      name,
      [code, out, err.includes(why), existsSync(join(at.cwd, ".aletha"))],
      [1, "", true, false],
    );
  }
}

export default function drive() {
  for (const harness of Object.keys(HARNESSES)) driveHarness(harness);
  driveHarness("codex", "codex-legacy");
  driveRefusals();
}
