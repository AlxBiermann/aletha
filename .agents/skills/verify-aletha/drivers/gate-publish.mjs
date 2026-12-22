// Driver of features/gate-publish.md: `aletha gate publish`, and the two commands of the printed
// workflow (`aletha gate workflow`) run together across its two jobs. Contract: ../SKILL.md.
// Nothing runs on GitHub Actions and nothing calls GitHub: the steps' `run:` lines are taken from
// the printed text and run as Actions runs a step, the artifact is a copied file, and the API is a
// stub on 127.0.0.1 on a port the OS picks (never printed). The token is a dummy.
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  aletha,
  commitAt,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = ["gate/results/red.json", "gate/results/invalid.json"];

/** A dummy token: never a real one, recognizable in any output it leaks into. */
const TOKEN = "dummy-token-5e1d7b-for-the-local-stub";
const CHECK_RUNS = "POST /repos/acme/widgets/check-runs";
const NAMES = ["aletha/guardrails", "aletha/evidence", "aletha/feature-map"];
const ACCESS =
  "gate publish: the token needs write access to Checks (in a workflow: permissions: { checks: write }); a pull request from a fork gets a read-only token";
const REFUSED = `gate publish: ${CHECK_RUNS}: 403 Resource not accessible by integration`;
/** One green check in guardrails, one red check in evidence, none in feature-map. */
const GATE_CONFIG = {
  schema: 1,
  checks: [
    { id: "lint", phase: "static", group: "guardrails", run: "exit 0" },
    {
      id: "proofs",
      phase: "static",
      group: "evidence",
      run: "echo P1: stale; exit 1",
      fix: "run the proofs again",
    },
  ],
};

const indentOf = (line) => /^ */.exec(line)[0].length;
const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");

/** The code lines under the line `header` (exact), up to the next code line indented no deeper. */
function block(lines, header) {
  const start = lines.indexOf(header);
  if (start === -1) throw new DriveFailure(`the workflow has no line ${JSON.stringify(header)}`);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (isCode(line) && indentOf(line) <= indentOf(header)) break;
    if (isCode(line)) body.push(line);
  }
  return body;
}

/** Each step of job `job` as its lines, the `- ` of the first one replaced by two spaces. */
function stepsOf(lines, job) {
  const steps = [];
  for (const line of block(block(lines, `  ${job}:`), "    steps:")) {
    if (line.startsWith("      - ")) steps.push([`        ${line.slice(8)}`]);
    else steps.at(-1).push(line);
  }
  return steps;
}

/** A one-line YAML scalar as its text: single quotes removed, `''` read as `'`. */
function scalar(value) {
  const quoted = value.startsWith("'") && value.endsWith("'") && value.length > 1;
  return quoted ? value.slice(1, -1).replaceAll("''", "'") : value;
}

/** The value of the key `key` at the step's own level, or null. */
function field(step, key) {
  const prefix = `        ${key}: `;
  const line = step.find((candidate) => candidate.startsWith(prefix));
  return line === undefined ? null : scalar(line.slice(prefix.length));
}

/** The mapping under the step's key `key` (`with`, `env`) as an object of strings; `{}` without. */
function mapping(step, key) {
  if (!step.includes(`        ${key}:`)) return {};
  const lines = block(step, `        ${key}:`).filter((line) => indentOf(line) === 10);
  return Object.fromEntries(
    lines.map((line) => {
      const [name, value] = line.trim().split(/: (.*)/s);
      return [name, scalar(value)];
    }),
  );
}

/** The one step of `job` for which `test(step)` holds. */
function oneStep(lines, job, what, test) {
  const found = stepsOf(lines, job).filter(test);
  if (found.length !== 1) {
    throw new DriveFailure(`job ${job}: expected one step that ${what}, found ${found.length}`);
  }
  return found[0];
}

/** `text` with the Actions expressions of `values` replaced; any other expression is a failure. */
function evaluated(text, values) {
  let result = text;
  for (const [expression, value] of Object.entries(values)) {
    result = result.replaceAll(`\${{ ${expression} }}`, value);
  }
  if (result.includes("${{"))
    throw new DriveFailure(`an expression the driver cannot fill: ${text}`);
  return result;
}

/** `path` as one shell word. */
const word = (path) =>
  /^[A-Za-z0-9_./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;

/** Runs `script` as Actions runs a `run:` step, in `cwd`, with exactly `env`; stdout, then stderr. */
function runStep(script, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      cwd,
      env,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out: out + err }));
  });
}

/** Starts the stub; `state.status` picks its answer, `state.requests` records every request. */
async function startStub() {
  const state = { status: 201, requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const call = `${req.method} ${req.url}`;
      state.requests.push({ call, auth: req.headers.authorization, body });
      const known = call === CHECK_RUNS;
      const status = known ? state.status : 404;
      const answers = {
        201: { id: state.requests.length },
        403: { message: "Resource not accessible by integration" },
        404: { message: "Not Found" },
      };
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(answers[status]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, state, stop };
}

/** The printed workflow as lines, and the `--cli` value it was printed for. */
function printedWorkflow() {
  const cli = `${word(process.execPath)} ${word(BIN)}`;
  const { code, out } = aletha(["gate", "workflow", "--cli", cli], makeTempDir());
  if (code !== 0) throw new DriveFailure(`gate workflow exited ${code}: ${out}`);
  console.log(
    '## the workflow is printed for --cli "<node> <the source CLI>" and read as two jobs',
  );
  const lines = out.split("\n");
  for (const job of ["judge", "publish"]) {
    const names = stepsOf(lines, job).map((step) => field(step, "name") ?? field(step, "uses"));
    console.log(`${job}: ${names.length} steps`);
  }
  const reaching = block(lines, "  publish:").filter((line) =>
    /working-directory: pr$|path: pr$|\.\.\/pr/.test(line),
  );
  if (reaching.length > 0) {
    throw new DriveFailure(`the job publish reaches pr/: ${reaching.join(" | ")}`);
  }
  console.log("publish has no step with working-directory: pr, path: pr or ../pr\nok\n");
  return { lines, cli };
}

/**
 * One small repository as the two checkouts of `judge`: `base/` on the default branch with the
 * gate config, `pr/` on a branch one commit ahead. Returns the job's directory and both commits.
 */
function checkouts() {
  const origin = makeTempDir();
  initRepo(origin, [OWNER_MARKER]);
  mkdirSync(join(origin, ".aletha"));
  const base = commitAt(origin, "base", "2026-11-02T10:00:00Z", {
    ".aletha/gate.json": `${JSON.stringify(GATE_CONFIG, null, 2)}\n`,
    "app.txt": "one\n",
  });
  git(["switch", "-q", "-c", "feature"], origin);
  const head = commitAt(origin, "change", "2026-11-03T10:00:00Z", { "app.txt": "two\n" });
  const job = makeTempDir();
  git(["clone", "-q", "--branch", "main", origin, join(job, "base")], job);
  git(["clone", "-q", "--branch", "feature", origin, join(job, "pr")], job);
  return { origin, job, base, head };
}

/** Prints a step's transcript without the machine's paths and asserts its exit code. */
function expectStep({ label, shown, result, exit, expected }) {
  console.log(`## ${label}`);
  console.log(`$ ${shown}`);
  process.stdout.write(result.out);
  console.log(`exit ${result.code}`);
  if (result.out.includes(TOKEN)) throw new DriveFailure(`${label}: the output holds the token`);
  if (result.code !== exit || (expected !== undefined && result.out !== expected)) {
    throw new DriveFailure(
      `${label}: expected exit ${exit}${expected === undefined ? "" : ` and output ${JSON.stringify(expected)}`}, got exit ${result.code} and ${JSON.stringify(result.out)}`,
    );
  }
}

/** Runs the gate step of `judge` and returns the results file the upload step names. */
async function judge({ lines, cli }, { job, head }) {
  const step = oneStep(lines, "judge", "runs gate run", (candidate) =>
    (field(candidate, "run") ?? "").includes(" gate run "),
  );
  const upload = oneStep(lines, "judge", "uploads the artifact", (candidate) =>
    (field(candidate, "uses") ?? "").startsWith("actions/upload-artifact@"),
  );
  const temp = join(job, "runner-temp");
  mkdirSync(temp);
  const run = field(step, "run");
  const env = { PATH: ENV.PATH, RUNNER_TEMP: temp, ...mapping(step, "env") };
  const result = await runStep(run, join(job, field(step, "working-directory")), env);
  expectStep({
    label: "judge: the gate step, run as Actions runs it (bash -eo pipefail, RUNNER_TEMP only)",
    shown: `${run.replace(cli, "<node> <cli>")}   (cwd: base/)`,
    result,
    exit: 1,
    expected:
      "✔ lint\n✖ proofs\n\n✖ proofs\nP1: stale\nfix: run the proofs again\n\ngate: RED (proofs)\n",
  });
  const file = evaluated(mapping(upload, "with").path, { "runner.temp": temp });
  if (!existsSync(file))
    throw new DriveFailure("the gate step wrote no file where the upload reads");
  if (JSON.parse(readFileSync(file, "utf8")).head !== head) {
    throw new DriveFailure("the results file does not name the head commit of pr/");
  }
  console.log(
    `the upload step's file ${basename(file)} exists and names the head commit of pr/\nok\n`,
  );
  return file;
}

/** The ID of `judge`'s upload; without one the action would take every artifact of the run. */
const RESULTS_ID = "needs.judge.outputs.results-id";

/**
 * The job `publish` on its own runner: a `base/` checkout and no `pr/`, a second `RUNNER_TEMP`
 * that holds only the directory the download step names. Returns how to run the publishing step.
 */
function publishJob({ lines, cli }, { origin }, stub) {
  const step = oneStep(lines, "publish", "runs gate publish", (candidate) =>
    (field(candidate, "run") ?? "").includes(" gate publish "),
  );
  const download = oneStep(lines, "publish", "downloads the artifact", (candidate) =>
    (field(candidate, "uses") ?? "").startsWith("actions/download-artifact@"),
  );
  const taken = mapping(download, "with");
  const byId = taken["artifact-ids"] === `\${{ ${RESULTS_ID} }}` && !("name" in taken);
  if (!byId || field(download, "if") !== `\${{ ${RESULTS_ID} != '' }}`) {
    throw new DriveFailure("publish does not take the results by the ID of judge's upload");
  }
  const job = makeTempDir();
  git(["clone", "-q", "--branch", "main", origin, join(job, "base")], job);
  const temp = join(job, "runner-temp");
  const received = evaluated(mapping(download, "with").path, { "runner.temp": temp });
  mkdirSync(received, { recursive: true });
  const run = field(step, "run");
  /** Runs the step for the head commit `sha`; the output without this run's temp path and commit. */
  const start = async (sha) => {
    const env = Object.fromEntries(
      Object.entries(mapping(step, "env")).map(([name, value]) => [
        name,
        evaluated(value, { "github.token": TOKEN, "github.event.pull_request.head.sha": sha }),
      ]),
    );
    stub.state.requests.length = 0;
    const { code, out } = await runStep(run, join(job, field(step, "working-directory")), {
      PATH: ENV.PATH,
      RUNNER_TEMP: temp,
      GITHUB_REPOSITORY: "acme/widgets",
      GITHUB_API_URL: stub.url,
      ...env,
    });
    return { code, out: out.replaceAll(temp, "$RUNNER_TEMP").replaceAll(sha, "<head>") };
  };
  const shown = `${run.replace(cli, "<node> <cli>")}   (cwd: base/, env: GITHUB_TOKEN=<dummy> HEAD_SHA=<head>)`;
  return { received, start, shown };
}

/** What the stub received, as `<name> <conclusion>` each; every request checked on the way. */
function received(stub, head) {
  return stub.state.requests.map(({ call, auth, body }) => {
    const request = JSON.parse(body);
    if (call !== CHECK_RUNS) throw new DriveFailure(`the stub received ${call}`);
    if (auth !== `Bearer ${TOKEN}`) throw new DriveFailure(`${call} came without the dummy token`);
    if (request.head_sha !== head || request.status !== "completed") {
      throw new DriveFailure(`${request.name}: not a completed check run on the head commit`);
    }
    return `${request.name} ${request.conclusion}`;
  });
}

/** A refusal before any request: the exact line, exit 1, and nothing at the stub. */
async function expectRefused(stub, publish, { label, sha, line }) {
  const result = await publish.start(sha);
  expectStep({ label, shown: publish.shown, result, exit: 1, expected: `${line}\n` });
  if (stub.state.requests.length > 0) throw new DriveFailure(`${label}: a request was sent`);
  console.log("the stub received nothing\nok\n");
}

/** The four files a judging job could leave at the path; none is published. */
async function driveUntrusted(stub, publish, file, { head }) {
  const target = join(publish.received, basename(file));
  const path = `$RUNNER_TEMP/${basename(publish.received)}/${basename(file)}`;
  rmSync(target);
  copyFileSync(join(FIXTURES, "gate/results/red.json"), target);
  await expectRefused(stub, publish, {
    label: "a results file that judged another commit publishes nothing",
    sha: head,
    line: `gate publish: the results judge ${"1".repeat(40)}, not <head>; nothing was published`,
  });
  copyFileSync(join(FIXTURES, "gate/results/invalid.json"), target);
  await expectRefused(stub, publish, {
    label: "a results file whose stored conclusion its checks do not imply publishes nothing",
    sha: head,
    line: `gate publish: results invalid: ${path}\n  groups.1.conclusion: must be failure, as its checks imply`,
  });
  rmSync(target);
  symlinkSync(file, target);
  await expectRefused(stub, publish, {
    label: "a symbolic link at the path is not followed, also to a valid results file",
    sha: head,
    line: `gate publish: results not a regular file: ${path} is a symbolic link, which is not followed`,
  });
  rmSync(target);
  writeFileSync(target, readFileSync(file, "utf8").padEnd(1024 * 1024 + 1, " "));
  await expectRefused(stub, publish, {
    label: "a results file over 1 MiB is refused before it is parsed",
    sha: head,
    line: `gate publish: results too large: ${path}: 1048577 bytes, at most 1048576`,
  });
}

export default async function drive() {
  const workflow = printedWorkflow();
  const repo = checkouts();
  const file = await judge(workflow, repo);
  const stub = await startStub();
  try {
    const publish = publishJob(workflow, repo, stub);
    copyFileSync(file, join(publish.received, basename(file)));
    console.log(
      `the hand-over: ${basename(file)} copied into the second RUNNER_TEMP's ${basename(publish.received)}/, which stands for the artifact\n`,
    );
    expectStep({
      label: "publish: the publishing step creates the three check runs on the head commit",
      shown: publish.shown,
      result: await publish.start(repo.head),
      exit: 0,
      expected: `${["success", "failure", "failure"].map((conclusion, at) => `published ${NAMES[at]}: ${conclusion}`).join("\n")}\n`,
    });
    console.log(`stub received: ${received(stub, repo.head).join(", ")}`);
    const evidence = JSON.parse(stub.state.requests[1].body).output;
    console.log(
      `the evidence check run's title: ${evidence.title}\nits summary:\n${evidence.summary}`,
    );
    console.log("ok\n");

    stub.state.status = 403;
    expectStep({
      label: "a 403 from the API: every group is still sent, the access is named once, exit 1",
      shown: publish.shown,
      result: await publish.start(repo.head),
      exit: 1,
      expected: `${[REFUSED, REFUSED, REFUSED, ACCESS, `gate publish: not published: ${NAMES.join(", ")}`].join("\n")}\n`,
    });
    if (received(stub, repo.head).length !== 3) throw new DriveFailure("403: not three requests");
    console.log("the stub received three requests\nok\n");

    stub.state.status = 201;
    await driveUntrusted(stub, publish, file, repo);
  } finally {
    await stub.stop();
  }
}
