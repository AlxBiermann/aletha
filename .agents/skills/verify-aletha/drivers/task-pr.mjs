// Real CLI, a private ALETHA_HOME, one local bare remote and an API confined to loopback.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  commitAt,
  git,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const policy = "policy/cases/valid/tracker-local-without-board.json";
export const fixtures = [policy];
const date = "2026-12-10T12:00:00Z";
const token = "dummy-for-loopback-only";
const task = `# Export CSV
## Goal
Include every row.
## Proof criteria
- [ ] **P1** The report contains a header.
## Scope
- \`report.csv\`
## Blocked by
none
## Playbook
feature
`;

function check(ok, problem) {
  if (!ok) throw new DriveFailure(problem);
}

async function stub() {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const pull = { number: 42, html_url: `${base}/acme/reports/pull/42` };
      const open = calls.some((call) => call.method === "POST");
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.method === "GET" ? (open ? [pull] : []) : pull));
    });
  });
  await new Promise((resolve, reject) =>
    server.on("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, server, base };
}

async function command(cwd, env, args, exit, expected) {
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (out += data));
  const code = await new Promise((resolve, reject) =>
    child.on("error", reject).on("close", resolve),
  );
  console.log(`$ aletha ${args.join(" ")}\n${out}exit ${code}`);
  check(code === exit && out.includes(expected), `expected exit ${exit} and ${expected}`);
  return out;
}

function checkCalls(calls, branch) {
  const path = "/repos/acme/reports/pulls";
  const query = new URLSearchParams({ head: `acme:${branch}`, state: "open" });
  const get = `GET ${path}?${query}`;
  const expected = [get, `POST ${path}`, get, `PATCH ${path}/42`];
  const actual = calls.map(({ method, url }) => `${method} ${url}`);
  console.log(actual.join("\n"));
  check(actual.join("\n") === expected.join("\n"), "wrong API sequence");
  check(
    calls.every((call) => call.auth === `Bearer ${token}`),
    "missing test authorization",
  );
  const create = JSON.parse(calls[1].body);
  check(
    create.draft &&
      create.base === "main" &&
      create.head === branch &&
      create.title === "feat: Export CSV",
    "wrong draft fields",
  );
  for (const text of [
    "Include every row.",
    "The report contains a header.",
    "Frozen on",
    "1 proofs, all as expected",
    "name,count",
    "not on a clean checkout",
    "## Review",
    "Reviewer: `second agent`. Verdict: **changes-requested**.",
    "| major | `report.csv:1` | `missing total` | `ticket:#9` |",
  ]) {
    check(create.body.includes(text), `draft is missing ${text}`);
  }
  const update = JSON.parse(calls[3].body);
  check(
    Object.keys(update).join() === "body" &&
      update.body.includes("revised criterion") &&
      update.body.includes("name,total") &&
      update.body.includes("## Review") &&
      update.body.includes("`fixed`"),
    "PATCH did not replace just the description with current evidence",
  );
  console.log(`draft description:\n${create.body}\nupdated description:\n${update.body}`);
}

export default async function drive() {
  const dir = makeTempDir();
  const cwd = join(dir, "app");
  mkdirSync(cwd);
  initRepo(cwd, []);
  commitAt(cwd, "base", date, { "README.md": "Reports\n" });
  const remote = join(dir, "bare.git");
  git(["init", "--bare", "-q", "-b", "main", remote], cwd);
  git(["remote", "add", "team", remote], cwd);
  const env = {
    ...ENV,
    ALETHA_HOME: join(dir, "home"),
    GITHUB_TOKEN: "",
    GH_TOKEN: "",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const run = (args, exit, text) => command(cwd, env, args, exit, text);
  const named = await run(["local", "path"], 1, "no local folder");
  const folder = /no local folder \((.+)\);/.exec(named)?.[1];
  check(folder, "local path did not name the folder");
  const state = join(folder, ".aletha");
  mkdirSync(state, { recursive: true });
  copyFileSync(join(FIXTURES, policy), join(state, "policy.json"));
  writeFileSync(
    join(state, "gate.json"),
    JSON.stringify({
      schema: 1,
      checks: [
        { id: "csv", run: "test -s report.csv" },
        { id: "review", use: "aletha/review" },
      ],
    }),
  );
  const review = async (resolution) => {
    const changedHash = (await run(["review", "hash"], 0, "\n")).trim();
    check(/^[a-f0-9]{64}$/.test(changedHash), "invalid change key");
    const finding = {
      severity: "major",
      file: "report.csv",
      line: 1,
      summary: "missing total",
      resolution,
    };
    writeFileSync(
      join(state, "evidence/1/review.json"),
      JSON.stringify({
        schema: 1,
        issue: 1,
        reviewer: "second agent",
        changedHash,
        verdict: "changes-requested",
        findings: [finding],
      }),
    );
  };
  const file = join(dir, "task.md");
  writeFileSync(file, task);
  await run(["task", "new", file, "--status", "Ready"], 0, "#1");
  await run(["task", "start", "1"], 0, "started: #1");
  const branch = gitAt(["branch", "--show-current"], cwd, date);
  const tip = () =>
    gitAt(
      ["--git-dir", remote, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`],
      cwd,
      date,
    );
  const head = commitAt(cwd, "export", date, { "report.csv": "name,count\n" });
  const { server, calls, base } = await stub();
  try {
    env.GITHUB_API_URL = base;
    const args = ["--remote", "team", "--repo", "acme/reports"];
    const pr = ["task", "pr", ...args];
    await run(pr, 1, "not Done");
    await run(["evidence", "run", "P1", "check the header", "--", "cat report.csv"], 0, "P1");
    await review("ticket:#9");
    await run(["task", "done"], 0, "verified: #1");
    await run(pr, 1, "GITHUB_TOKEN or GH_TOKEN");
    env.GH_TOKEN = token;
    await run(["task", "pr"], 1, "--remote");
    check(!tip() && !calls.length, "a refusal pushed or called the API");
    const url = `${base}/acme/reports/pull/42`;
    await run(pr, 0, `draft pull request: ${url}`);
    check(tip() === head, "the draft branch was not pushed");
    await run(["task", "show", "1"], 0, url);
    const next = commitAt(cwd, "rename header", date, { "report.csv": "name,total\n" });
    await run(pr, 1, "stale; run aletha task done again");
    check(tip() === head && calls.length === 2, "stale evidence escaped");
    await run(["task", "done"], 1, "changedHash is stale");
    await review("fixed");
    writeFileSync(join(state, "tasks/1.md"), task.replace("a header", "the total header"));
    await run(["task", "done", "--criteria-changed", "revised criterion"], 0, "verified: #1");
    await run(["task", "pr", "1", ...args, "--api-url", base], 0, `updated: ${url}`);
    check(tip() === next, "the updated branch was not pushed");
    checkCalls(calls, branch);
    const saved = JSON.parse(readFileSync(join(state, "tasks/1.json"), "utf8"));
    check(
      saved.prUrl === url && saved.status === "Done",
      "task record did not keep the URL and Done status",
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
