// Driver of features/correct-transcript.md: `aletha correct transcript`. Contract: ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { BIN, DriveFailure, ENV, FIXTURES, makeTempDir } from "../scripts/drive.mjs";

const SESSION = "corrections/transcript/session.json";
const REPLIES = "corrections/transcript/replies.json";
const POLICY = "decide/doctor-policy.json";
export const fixtures = [SESSION, REPLIES, POLICY];

const read = (path) => JSON.parse(readFileSync(join(FIXTURES, path), "utf8"));
const NAME = "session.json";
const CACHE = ".aletha/.cache/corrections";
const QUEUE = ".aletha/corrections.jsonl";
const HOSTED = { provider: "typesafe", model: "jev-1.14.0" };
const NOTE = "transcript: possible human correction; review locally";
const row = (date, name, source, note) =>
  `${JSON.stringify({ date, class: name, source, note, rule: null })}\n`;
const ROWS =
  row(
    "2026-11-03",
    "missing-evidence",
    "https://example.invalid/pull/1",
    "Shipped with no proof.",
  ) + row("2026-11-04", "wrong-layer", "https://example.invalid/pull/2", "IO in the pure core.");

const { harness, session, turns } = read(SESSION);
const sourceOf = (turn) => `transcript:${harness}:${session}:turn:${turn}`;
const textOf = (turn) => turns.find((each) => each.turn === turn).text;
const queued = (turn) =>
  row(turns.find((each) => each.turn === turn).date, "unclassified", sourceOf(turn), NOTE);
/** The requests a first run makes, by step and human turn, and the agent text each may hold. */
const FIRST = [
  ["screen", 1, null],
  ["screen", 3, 2],
  ["class", 3],
  ["screen", 5, 4],
  ["class", 5],
  ["screen", 7, 6],
  ["screen", 9, 8],
  ["class", 9],
  ["screen", 10, null],
];
const AGAIN = FIRST.filter(([, turn]) => [1, 7, 10].includes(turn));

/** A repository opted in to the model at `url`, on ticket 7, with the session in its cache. */
function repository(url, decisionModel = { provider: "local", model: "kev-latest", baseUrl: url }) {
  const home = makeTempDir();
  const cwd = join(home, "repo");
  mkdirSync(join(cwd, ".aletha"), { recursive: true });
  // No CI, gate or proof variable: the command refuses in each of them.
  const env = {
    PATH: ENV.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "",
    NO_COLOR: "1",
  };
  const git = (...args) => {
    const run = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (run.status !== 0) throw new DriveFailure(`git ${args[0]}: ${run.stderr}`);
  };
  initScratchGit({ cwd, env, branch: "main", quiet: true });
  const policy = { ...read(POLICY), board: { repo: "acme/widgets" }, decisionModel };
  writeFileSync(join(cwd, ".aletha/policy.json"), JSON.stringify(policy));
  writeFileSync(join(cwd, QUEUE), ROWS);
  writeFileSync(join(cwd, ".gitignore"), ".aletha/.cache/\n");
  git("add", "-A");
  git("-c", "user.name=drive", "-c", "user.email=drive@example.invalid", "commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("remote", "add", "origin", "git@github.com:acme/widgets.git");
  git("switch", "-qc", `${policy.branchPrefix}7-transcript`);
  mkdirSync(join(cwd, CACHE), { recursive: true });
  writeFileSync(join(cwd, CACHE, NAME), JSON.stringify(read(SESSION)));
  chmodSync(join(cwd, CACHE, NAME), 0o600);
  return { cwd, env };
}

/** Runs the real CLI without blocking the stub in this process; prints and returns the result. */
async function transcript(label, { cwd, env }, ...args) {
  const child = spawn(process.execPath, [BIN, "correct", "transcript", ...args], { cwd, env });
  const streams = { out: "", err: "" };
  child.stdout.setEncoding("utf8").on("data", (text) => (streams.out += text));
  child.stderr.setEncoding("utf8").on("data", (text) => (streams.err += text));
  await once(child, "close");
  console.log(`## ${label}\n$ aletha correct transcript ${args.join(" ")}`);
  process.stdout.write(streams.out + streams.err);
  console.log(`exit ${child.exitCode}\n`);
  return { code: child.exitCode, ...streams };
}

function same(label, actual, expected) {
  if (isDeepStrictEqual(actual, expected)) return;
  throw new DriveFailure(
    `${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
  );
}

const stagedCount = (cwd) => {
  const root = join(cwd, ".aletha/.cache/usage/pending");
  if (!existsSync(root)) return 0;
  return readdirSync(root).flatMap((binding) => readdirSync(join(root, binding))).length;
};

/** What a request must hold: exactly the turn's texts, or the human text and the two classes. */
function expectedState([step, turn, agent]) {
  if (step === "class") return { note: textOf(turn) };
  return { human: textOf(turn), agent: agent === null ? null : textOf(agent) };
}

function checkRequests(label, seen, expected) {
  same(
    `${label}: the requests`,
    seen.map(({ body }) => JSON.parse(JSON.parse(body).state)),
    expected.map(expectedState),
  );
  for (const { route, auth, body } of seen) {
    same(`${label}: route and credential`, [route, auth], ["POST /v1/systemone", undefined]);
    const leaked = [session, "transcript:", "2026-", "example.invalid", CACHE, QUEUE].filter(
      (text) => body.includes(text),
    );
    same(`${label}: metadata in a request`, leaked, []);
  }
  console.log(`stub saw ${seen.length} keyless POSTs in turn order; texts only, no metadata\n`);
}

/** The recorded reply for a request; null is an HTTP failure. */
function replyTo(replies, body) {
  const asked = JSON.parse(body);
  const state = JSON.parse(asked.state);
  const step = "note" in state ? "class" : "screen";
  const { turn } = turns.find(({ text }) => text === (state.note ?? state.human));
  const reply = structuredClone(replies[step][turn]);
  for (const [name, answer] of Object.entries(reply?.answers ?? {})) {
    if (answer.type !== "choice") continue;
    for (const option of Object.keys(asked.questions[name].criteria)) {
      answer.probabilities[option] ??= 0;
    }
  }
  return reply;
}

async function driveRefusals(url, seen) {
  const cases = [
    [
      "without --opt-in",
      repository(url),
      ["--session", NAME],
      "error: required option '--opt-in' not specified\n",
    ],
    [
      "with a hosted policy",
      repository(url, HOSTED),
      ["--opt-in", "--session", NAME],
      'correct transcript: L-4 runs locally: set decisionModel.provider to "local"; nothing sent\n',
    ],
  ];
  for (const [label, repo, args, refused] of cases) {
    const { code, out, err } = await transcript(`${label} it is refused`, repo, ...args);
    same(label, [code, out, err.startsWith(refused)], [1, "", true]);
    same(
      `${label}: requests, usage and queue`,
      [seen.length, stagedCount(repo.cwd), readFileSync(join(repo.cwd, QUEUE), "utf8")],
      [0, 0, ROWS],
    );
  }
  console.log("stub saw no request; queue unchanged\n");
}

const decision = (turn, question, value) =>
  `decision: turn ${turn} ${question} = ${value} (model: kev-1.0)\n`;
const summary = (added, known) =>
  `correct transcript: ${added} added to ${QUEUE}, ${known} already queued, 1 no, 1 unsure, 1 unavailable\n`;

async function driveSession(url, seen) {
  const repo = repository(url);
  const args = ["--opt-in", "--session", NAME];
  const first = await transcript("a consented session is screened turn by turn", repo, ...args);
  same("first run", first, {
    code: 0,
    out: [
      `+ unclassified ${sourceOf(3)}`,
      "  proposal missing-evidence p=0.7, not recorded",
      `+ unclassified ${sourceOf(5)}`,
      "  proposal none: no class fits",
      `+ unclassified ${sourceOf(9)}`,
      "  proposal none: skipped: HTTP 503",
      `skipped ${sourceOf(10)}: HTTP 503`,
      `${summary("3 entries", 0)}triage: read each turn in your own session, then give its line a class or dismissed (.agents/skills/correct/references/triage.md)`,
      "",
    ].join("\n"),
    err: [
      decision(3, "correction", "yes"),
      decision(3, "forward", "missing-evidence"),
      decision(3, "forwardFits", "yes"),
      decision(3, "reverse", "missing-evidence"),
      decision(3, "reverseFits", "yes"),
      decision(5, "correction", "yes"),
      decision(9, "correction", "yes"),
    ].join(""),
  });
  checkRequests("first run", seen, FIRST);
  const queue = ROWS + queued(3) + queued(5) + queued(9);
  same("queue rows", readFileSync(join(repo.cwd, QUEUE), "utf8"), queue);
  same("staged calls, one per POST", stagedCount(repo.cwd), FIRST.length);

  seen.length = 0;
  const second = await transcript("a second run asks only what is still open", repo, ...args);
  const out = `skipped ${sourceOf(10)}: HTTP 503\n${summary("0 entries", 3)}`;
  same("second run", second, { code: 0, out, err: "" });
  checkRequests("second run", seen, AGAIN);
  same("queue after the second run", readFileSync(join(repo.cwd, QUEUE), "utf8"), queue);
}

export default async function drive() {
  const replies = read(REPLIES);
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (text) => (body += text));
    req.on("end", () => {
      seen.push({ route: `${req.method} ${req.url}`, auth: req.headers.authorization, body });
      const reply = replyTo(replies, body);
      res.writeHead(reply === null ? 503 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply ?? "private-response-marker"));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    await driveRefusals(url, seen);
    await driveSession(url, seen);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
