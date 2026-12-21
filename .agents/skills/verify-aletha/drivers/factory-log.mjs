// Driver of features/factory-log.md: `aletha factory admit` and `settle` write the audit log to a
// stub of GitHub's contents API on 127.0.0.1, `aletha factory log` reads it offline from a local
// branch. Contract: ../SKILL.md. The token is a dummy; nothing calls GitHub.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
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
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const AUTOMATIONS = "factory/automations/valid.json";
const POLICY = "policy/valid/.aletha/policy.json";
export const fixtures = [AUTOMATIONS, POLICY];

const TOKEN = "dummy-token-for-the-local-stub";
const REPO = "/repos/acme/widgets";
const DATE = "2026-12-01T10:00:00Z";

function check(ok, problem) {
  if (!ok) throw new DriveFailure(problem);
}

const blobSha = (text) => createHash("sha1").update(text).digest("hex");

/**
 * The stub: one repository without the branch at first; a write needs the SHA of the file it
 * replaces. `state.fault` answers the next PUT: `race` lets another writer in first, `lost` writes
 * and drops the connection, `denied` is a 403.
 */
async function startStub() {
  const state = { files: null, calls: [], fault: null };
  const put = (file, body) => {
    const before = state.files.get(file);
    if (before !== undefined && body.sha !== blobSha(before)) return [409, { message: "stale" }];
    state.files.set(file, Buffer.from(body.content, "base64").toString("utf8"));
    return [200, { content: {} }];
  };
  const answer = (method, path, body) => {
    const file = path.split("/contents/")[1];
    if (method === "GET" && file !== undefined) {
      const text = state.files?.get(file);
      if (text === undefined) return [404, { message: "Not Found" }];
      const content = Buffer.from(text).toString("base64");
      return [200, { type: "file", sha: blobSha(text), encoding: "base64", content }];
    }
    if (method === "GET") return state.files === null ? [404, { message: "Not Found" }] : [200, {}];
    if (method === "POST" && path.endsWith("/git/refs")) state.files = new Map();
    if (method === "POST") return [201, { sha: blobSha(path) }];
    const fault = state.fault;
    state.fault = null;
    if (fault === "denied") return [403, { message: "Resource not accessible by integration" }];
    if (fault === "race") state.files.set(file, `${state.files.get(file) ?? ""}${otherLine()}`);
    const done = put(file, body);
    return fault === "lost" ? null : done;
  };
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => (text += part));
    req.on("end", () => {
      const { pathname } = new URL(req.url, "http://stub");
      state.calls.push(`${req.method} ${pathname.replace(`${REPO}/`, "")}`);
      check(req.headers.authorization === `Bearer ${TOKEN}`, "a request without the dummy token");
      const reply = answer(req.method, pathname, text === "" ? null : JSON.parse(text));
      if (reply === null) return void req.socket.destroy();
      res.writeHead(reply[0], { "content-type": "application/json" });
      res.end(JSON.stringify(reply[1]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, state, stop };
}

/** The line of another writer: a merge, recorded between this writer's read and its write. */
function otherLine() {
  const entry = {
    schema: 1,
    at: new Date().toISOString(),
    run: "77.1",
    automation: "merge",
    action: "merge",
    subject: "#9",
    head: "9".repeat(40),
    level: 3,
    policy: "a".repeat(64),
    outcome: "done",
    reason: "gates green, inside the allowlist",
  };
  return `${JSON.stringify(entry)}\n`;
}

/** Runs the CLI while the stub answers in this process; its output without the changing parts. */
async function run(cwd, stub, { label, args, exit, includes }) {
  const env = {
    ...ENV,
    GITHUB_TOKEN: TOKEN,
    GITHUB_API_URL: stub.url,
    GITHUB_REPOSITORY: "acme/widgets",
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "4711",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env });
  let out = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (out += part));
  const code = await new Promise((resolve, reject) =>
    child.on("error", reject).on("close", resolve),
  );
  console.log(`## ${label}\n$ aletha ${args.join(" ")}\n${out}exit ${code}`);
  check(!out.includes(TOKEN), `${label}: the output holds the token`);
  check(code === exit, `${label}: expected exit ${exit}, got ${code}`);
  for (const text of includes) check(out.includes(text), `${label}: expected ${text}`);
  console.log("ok\n");
}

/** What the log holds, as `<automation> <action> <subject> <outcome> <tokens>` per line. */
function recorded({ state }) {
  const lines = [...(state.files?.values() ?? [])].join("").trimEnd().split("\n");
  return lines.filter(Boolean).map((line) => {
    const { automation, action, subject, outcome, tokens } = JSON.parse(line);
    return [automation, action, subject, outcome, tokens]
      .filter((part) => part !== undefined)
      .join(" ");
  });
}

function expectLog(stub, expected) {
  const lines = recorded(stub);
  console.log(`the log now holds:\n${lines.map((line) => `  ${line}`).join("\n")}\n`);
  check(lines.join("\n") === expected.join("\n"), `expected the log ${expected.join(" | ")}`);
}

function result(cwd, tokens) {
  const body = {
    schema: 1,
    automation: "maps",
    subject: "#12",
    run: "4711.1",
    base: "a".repeat(40),
    branch: "aletha/maps-4711-1",
    commits: ["b".repeat(40)],
    gate: "red",
    tokens,
    minutes: 3.2,
    failure: "gate-red",
    reason: "words from the job that ran the agent",
  };
  writeFileSync(join(cwd, "result.json"), JSON.stringify(body));
}

/** The log as a user reads it: the stub's files on a local branch `aletha/audit`, no network. */
function readOffline(cwd, { state }) {
  expectRun({
    label: "without the branch the log says how to fetch it",
    args: ["factory", "log"],
    cwd,
    exit: 1,
    includes: ["fix: git fetch origin aletha/audit:refs/remotes/origin/aletha/audit"],
  });
  const old = otherLine().replace(/"at":"[^"]+"/, '"at":"2026-11-30T08:00:00.000Z"');
  git(["switch", "-q", "--orphan", "aletha/audit"], cwd);
  mkdirSync(join(cwd, "audit"), { recursive: true });
  const files = { ...Object.fromEntries(state.files), "audit/2026-11.jsonl": old };
  commitAt(cwd, "audit", DATE, { ...files, "README.md": "# Audit log\n" });
  git(["switch", "-q", "main"], cwd);
  expectRun({
    label: "the log, oldest month first",
    args: ["factory", "log"],
    cwd,
    exit: 0,
    includes: [
      "2026-11-30T08:00:00.000Z merge merge #9 done",
      "maps agent-run #12 failed: agent run: gate-red (900 tokens)",
    ],
  });
  expectRun({
    label: "one automation, as CSV",
    args: ["factory", "log", "--automation", "merge", "--since", "2026-11-30", "--format", "csv"],
    cwd,
    exit: 0,
    includes: [
      "at,run,automation,action,subject,head,level,policy,outcome,reason,tokens\n2026-11-30T08:00:00.000Z,77.1,merge,merge,#9,",
      ',done,"gates green, inside the allowlist",\n',
    ],
  });
  expectExact({
    label: "nothing since a later day",
    args: ["factory", "log", "--since", "2999-01-01"],
    cwd,
    exit: 0,
    out: "no entries\n",
  });
  git(["switch", "-q", "aletha/audit"], cwd);
  commitAt(cwd, "tampered", DATE, { "audit/2026-11.jsonl": `${old}{"schema":1}\n` });
  git(["switch", "-q", "main"], cwd);
  expectRun({
    label: "one invalid line refuses the whole log, naming file, line and key",
    args: ["factory", "log"],
    cwd,
    exit: 1,
    includes: ["audit/2026-11.jsonl: line 2: at: required"],
  });
}

export default async function drive() {
  const cwd = makeTempDir();
  initRepo(cwd, [OWNER_MARKER, "result.json"]);
  mkdirSync(join(cwd, ".aletha"));
  copyFileSync(join(FIXTURES, POLICY), join(cwd, ".aletha/policy.json"));
  copyFileSync(join(FIXTURES, AUTOMATIONS), join(cwd, ".aletha/automations.json"));
  commitAt(cwd, "base", DATE, { "README.md": "Widgets\n" });
  const stub = await startStub();
  const admit = ["factory", "admit", "maps", "--subject", "#12"];
  const settle = ["factory", "settle", "maps", "--subject", "#12", "--result", "result.json"];
  try {
    await run(cwd, stub, {
      label: "the first record creates the branch",
      args: admit,
      exit: 0,
      includes: [
        "admitted: ",
        "maps agent-run #12 intended: starts an agent that may use 1000 tokens",
      ],
    });
    console.log(`${stub.state.calls.join("\n")}\n`);
    check(stub.state.calls.includes("POST git/refs"), "the branch was not created");
    expectLog(stub, ["maps agent-run #12 intended"]);

    result(cwd, 900);
    stub.state.fault = "race";
    await run(cwd, stub, {
      label: "another writer comes first: both lines are kept, the tokens recorded",
      args: settle,
      exit: 0,
      includes: ["settled: ", "failed: agent run: gate-red (900 tokens)"],
    });
    const settled = [
      "maps agent-run #12 intended",
      "merge merge #9 done",
      "maps agent-run #12 failed 900",
    ];
    expectLog(stub, settled);

    stub.state.fault = "denied";
    await run(cwd, stub, {
      label: "a refused write admits nothing",
      args: admit,
      exit: 1,
      includes: ["403 Resource not accessible by integration", "contents: write"],
    });
    expectLog(stub, settled);

    stub.state.fault = "lost";
    await run(cwd, stub, {
      label: "a write whose answer is lost is found by the next read, not written twice",
      args: admit,
      exit: 0,
      includes: ["admitted: "],
    });
    expectLog(stub, [...settled, "maps agent-run #12 intended"]);

    result(cwd, 1500);
    await run(cwd, stub, {
      label: "the second run used more",
      args: settle,
      exit: 0,
      includes: ["1500"],
    });
    await run(cwd, stub, {
      label: "the day has no room for a third run: refused, with the numbers in the log",
      args: admit,
      exit: 1,
      includes: ["day budget: 600 of 3000 tokens left on ", "a run may use 1000"],
    });
    expectLog(stub, [
      ...settled,
      "maps agent-run #12 intended",
      "maps agent-run #12 failed 1500",
      "maps refuse #12 done",
    ]);
  } finally {
    await stub.stop();
  }
  readOffline(cwd, stub);
}
