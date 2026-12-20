// Driver of features/correct-suggest.md: `aletha correct suggest`. Contract: ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  lstatSync,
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

const QUEUE = "corrections/suggest/queue.jsonl";
const REPLIES = "corrections/suggest/replies.json";
const POLICY = "decide/doctor-policy.json";
export const fixtures = [QUEUE, REPLIES, POLICY];

const NOTE = "Shipped the change without capturing a proof run.";
const ALIAS = "kev-latest";
const BUNDLE = ".aletha/evidence/7";
const PENDING = "repo/.aletha/.cache/usage/pending/";
const MEASURED = { measurement: "measured", model: "kev-1.0", input: 4211, output: 8 };
/** Classes that are queue states or old signal kinds, never the class of a mistake. */
const INELIGIBLE = ["unclassified", "dismissed", "revert", "workaround-comment"];
/** The one class of the fixture that shares no word with NOTE and sorts last: the 256th. */
const PRUNED = "zz-pruned";
/** Text of the queue that no request may hold: metadata, ineligible and pruned rows. */
const PRIVATE = [
  "private-source-marker",
  "private-rule-marker",
  "private-extra-marker",
  "private-unclassified-marker",
  "private-dismissed-marker",
  "private-legacy-marker",
  "private-pruned-marker",
  PRUNED,
  "reviewer",
  "2026-11-",
  "corrections.jsonl",
];
const RECORDS = ["forward = missing-evidence", "forwardFits = yes"]
  .concat(["reverse = missing-evidence", "reverseFits = yes"])
  .map((decision) => `decision: ${decision} (model: kev-1.0)\n`)
  .join("");

/** The options a request must offer, in forward order: every eligible class but the pruned one. */
function offered() {
  const notes = new Map();
  for (const line of readFileSync(join(FIXTURES, QUEUE), "utf8").trimEnd().split("\n")) {
    const entry = JSON.parse(line);
    if (INELIGIBLE.includes(entry.class)) continue;
    notes.set(entry.class, [...(notes.get(entry.class) ?? []), entry.note]);
  }
  if (notes.size !== 256 || !notes.has(PRUNED)) {
    throw new DriveFailure(`fixtures/${QUEUE}: expected 256 eligible classes with ${PRUNED}`);
  }
  notes.delete(PRUNED);
  return [...notes.keys()].sort().map((name) => ({
    id: `class:${name}`,
    text: JSON.stringify({ class: name, notes: notes.get(name).sort() }),
  }));
}

/** Writes the fixture queue and the policy into `root`, opted in when `url` is set. */
function alethaFiles(root, url) {
  mkdirSync(join(root, ".aletha"), { recursive: true });
  const policy = JSON.parse(readFileSync(join(FIXTURES, POLICY), "utf8"));
  if (url) policy.decisionModel = { provider: "local", model: ALIAS, baseUrl: url };
  writeFileSync(join(root, ".aletha/policy.json"), JSON.stringify(policy));
  copyFileSync(join(FIXTURES, QUEUE), join(root, ".aletha/corrections.jsonl"));
}

/**
 * A fresh repository under its own home with the fixture queue and a policy opted in by `url`.
 * Without `url` the work tree's policy names no model while the local folder's names `other`:
 * only the work tree's opt-out keeps the stub unasked.
 */
function repository(url, other) {
  const home = makeTempDir();
  const cwd = join(home, "repo");
  mkdirSync(cwd);
  const env = {
    PATH: ENV.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "",
    NO_COLOR: "1",
  };
  initScratchGit({ cwd, env, branch: "feature/7-suggest", quiet: true });
  if (!url) {
    // Asked before the work tree has a policy: then the CLI names the folder it would use.
    const named = spawnSync(process.execPath, [BIN, "local", "path"], {
      cwd,
      env,
      encoding: "utf8",
    });
    const folder = /no local folder \((.+)\);/.exec(named.stderr)?.[1];
    if (!folder) throw new DriveFailure(`aletha local path named no folder: ${named.stderr}`);
    alethaFiles(folder, other);
  }
  alethaFiles(cwd, url);
  writeFileSync(join(cwd, ".gitignore"), ".aletha/.cache/\n");
  mkdirSync(join(cwd, BUNDLE), { recursive: true });
  for (const name of ["evidence", "review"]) {
    writeFileSync(join(cwd, BUNDLE, `${name}.json`), `{"marker":"private-${name}"}\n`);
  }
  const identity = [
    "-c",
    `user.name=${ENV.GIT_AUTHOR_NAME}`,
    "-c",
    `user.email=${ENV.GIT_AUTHOR_EMAIL}`,
  ];
  for (const args of [
    ["add", "-A"],
    ["commit", "-qm", "base"],
  ]) {
    const run = spawnSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" });
    if (run.status !== 0) throw new DriveFailure(`git ${args[0]}: ${run.stderr}`);
  }
  return { home, cwd, env };
}

/** Every file under `dir` but git's own, with a digest of its bytes. */
function files(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.name !== ".git")
    .flatMap((entry) => {
      const path = join(prefix, entry.name);
      if (entry.isDirectory()) return files(join(dir, entry.name), path);
      const digest = createHash("sha256").update(readFileSync(join(dir, entry.name)));
      return [`${path} ${digest.digest("hex")}`];
    })
    .sort();
}

/** Leave the loopback server free to see any request, including an unexpected one at import. */
async function cli({ cwd, env }, ...args) {
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    out += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text) => {
    err += text;
  });
  await once(child, "close");
  return { out, err, code: child.exitCode };
}

/** The complete private handoff: one binding line and one call, with only ID and time variable. */
function staged(home, file, usage) {
  const path = file.split(" ")[0];
  const match = /^([0-9a-f]{64})\/([0-9a-f-]{36})\.json$/.exec(path.slice(PENDING.length));
  if (!match) throw new DriveFailure("unexpected pending path");
  const [, binding, callId] = match;
  const raw = readFileSync(join(home, path), "utf8");
  const at = /"at":"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)"/.exec(raw)?.[1];
  const call = { schema: 2, callId, issue: 7, at, provider: "local", ...usage };
  const line = `${JSON.stringify(call)}\n`;
  if (!at || raw !== `${JSON.stringify({ binding, usage: "commit" })}\n${line}`) {
    throw new DriveFailure("expected only the ticket binding and one dispatch with its usage");
  }
  return line;
}

/** Nothing but the private handoff may change before the separate, offline import. */
async function suggest(label, url, expected, requests, other) {
  const repo = repository(url, other);
  const before = files(repo.home);
  console.log(`## ${label}\n$ aletha correct suggest --note "${NOTE}"`);
  const { out, err, code } = await cli(repo, "correct", "suggest", "--note", NOTE);
  process.stdout.write(out + err);
  console.log(`exit ${code}`);
  if (code !== 0 || out !== expected.out || err !== (expected.err ?? "")) {
    throw new DriveFailure(`${label}: expected exit 0 and ${JSON.stringify(expected)}`);
  }
  const after = files(repo.home);
  const pending = after.filter((path) => path.startsWith(PENDING));
  if (
    pending.length !== (url ? 1 : 0) ||
    !isDeepStrictEqual(
      after.filter((path) => !path.startsWith(PENDING)),
      before,
    )
  ) {
    throw new DriveFailure(`${label}: unexpected file change or pending count`);
  }
  console.log(`${pending.length} pending; queue, policy and bundle unchanged`);
  if (url) {
    const line = staged(repo.home, pending[0], expected.usage);
    const sent = requests.length;
    console.log("$ aletha usage record --allow-none");
    const result = await cli(repo, "usage", "record", "--allow-none");
    const ledger = join(repo.cwd, BUNDLE, "usage.jsonl");
    if (
      result.code !== 0 ||
      requests.length !== sent ||
      !lstatSync(ledger, { throwIfNoEntry: false })?.isFile() ||
      files(repo.home).some((path) => path.startsWith(PENDING)) ||
      readFileSync(ledger, "utf8") !== line
    ) {
      throw new DriveFailure(`${label}: expected one unchanged call imported offline`);
    }
    console.log(`exit 0; imported one ${JSON.stringify(expected.usage)}; no new request`);
  }
  return repo.cwd;
}

function problemsOf(request, cwd, options) {
  if (request.method !== "POST" || request.path !== "/v1/systemone") return ["not the route"];
  if (request.auth !== undefined) return ["an Authorization header"];
  const leaked = [...PRIVATE, cwd].filter((text) => request.body.includes(text));
  if (leaked.length > 0) return leaked.map((text) => `the body holds ${JSON.stringify(text)}`);
  const body = JSON.parse(request.body);
  const { forward, forwardFits, reverse, reverseFits } = body.questions;
  const ids = options.map(({ id }) => id);
  const texts = options.map(({ text }) => text);
  const checks = {
    "fields other than model, state and questions": [
      Object.keys(body),
      ["model", "state", "questions"],
    ],
    "another model than the configured alias": [body.model, ALIAS],
    "a state other than the note": [body.state, JSON.stringify({ note: NOTE })],
    "other questions than two choices and their companions": [
      Object.keys(body.questions),
      ["forward", "forwardFits", "reverse", "reverseFits"],
    ],
    "forward options other than the 255 shortlisted classes": [
      Object.entries(forward.criteria),
      options.map(({ id, text }) => [id, text]),
    ],
    "reverse options not in the opposite order": [Object.keys(reverse.criteria), ids.toReversed()],
    "reverse descriptions that differ": [Object.values(reverse.criteria), texts.toReversed()],
    "a forward companion without the listed classes": [
      forwardFits,
      { ...forwardFits, type: "noul", criteria: { true: texts.join("\n") } },
    ],
    "a reverse companion without the listed classes": [
      reverseFits,
      { ...reverseFits, type: "noul", criteria: { true: texts.toReversed().join("\n") } },
    ],
  };
  return Object.entries(checks)
    .filter(([, [actual, wanted]]) => !isDeepStrictEqual(actual, wanted))
    .map(([problem]) => problem);
}

/** Exactly one keyless POST with the note and the shortlist in both orders, nothing else. */
function checkRequest(label, requests, cwd, options) {
  if (requests.length !== 1) {
    throw new DriveFailure(`${label}: expected one POST, saw ${requests.length}`);
  }
  const problems = problemsOf(requests[0], cwd, options);
  if (problems.length > 0)
    throw new DriveFailure(`${label}: the request has ${problems.join("; ")}`);
  console.log(
    `stub saw one keyless POST /v1/systemone: the note, ${options.length} classes in both orders, two companions; no metadata, no pruned or ineligible row\n`,
  );
  requests.length = 0;
}

/** The fixture reply with probability 0 for every asked option it does not name. */
function completed(reply, body) {
  const answers = structuredClone(reply.answers);
  for (const [name, answer] of Object.entries(answers)) {
    if (answer.type !== "choice") continue;
    for (const option of Object.keys(body.questions[name].criteria)) {
      answer.probabilities[option] ??= 0;
    }
  }
  return JSON.stringify({ ...reply, answers });
}

export default async function drive() {
  const replies = JSON.parse(readFileSync(join(FIXTURES, REPLIES), "utf8"));
  const options = offered();
  const requests = [];
  let reply = "agreement";
  const server = createServer((req, res) => {
    const request = {
      method: req.method,
      path: req.url,
      auth: req.headers.authorization,
      body: "",
    };
    requests.push(request);
    req.setEncoding("utf8").on("data", (text) => {
      request.body += text;
    });
    req.on("end", () => {
      res.writeHead(reply === null ? 503 : 200, { "Content-Type": "application/json" });
      res.end(
        reply === null
          ? "private-response-marker"
          : completed(replies[reply], JSON.parse(request.body)),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const off = "off: the work tree's policy names no model, its local folder's names the stub";
    await suggest(off, null, { out: "skipped: not configured\n" }, requests, url);
    if (requests.length !== 0) throw new DriveFailure("off: unexpected request");
    console.log("stub saw no request\n");
    let cwd = await suggest(
      "both orders agree",
      url,
      {
        out: "missing-evidence p=0.7\n",
        err: RECORDS,
        usage: MEASURED,
      },
      requests,
    );
    checkRequest("both orders agree", requests, cwd, options);
    reply = "disagreement";
    cwd = await suggest(
      "the orders disagree, each confidently",
      url,
      { out: "no class fits\n", usage: MEASURED },
      requests,
    );
    checkRequest("the orders disagree", requests, cwd, options);
    reply = null;
    cwd = await suggest(
      "the provider answers 503",
      url,
      { out: "skipped: HTTP 503\n", usage: { measurement: "unknown" } },
      requests,
    );
    checkRequest("the provider answers 503", requests, cwd, options);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
