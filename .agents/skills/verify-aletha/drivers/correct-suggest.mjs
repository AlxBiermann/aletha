// Driver of features/correct-suggest.md: `aletha correct suggest`. Contract: ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
  initScratchGit({ cwd, env, branch: "main", quiet: true });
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

/** Runs the command in a fresh repository; exact stdout, stderr and exit, no file changed. */
async function suggest(label, url, expected, other) {
  const { home, cwd, env } = repository(url, other);
  const before = files(home);
  console.log(`## ${label}\n$ aletha correct suggest --note "${NOTE}"`);
  const child = spawn(process.execPath, [BIN, "correct", "suggest", "--note", NOTE], { cwd, env });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    out += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text) => {
    err += text;
  });
  await once(child, "close");
  process.stdout.write(out + err);
  console.log(`exit ${child.exitCode}`);
  if (child.exitCode !== 0 || out !== expected.out || err !== (expected.err ?? "")) {
    throw new DriveFailure(`${label}: expected exit 0 and ${JSON.stringify(expected)}`);
  }
  if (!isDeepStrictEqual(files(home), before)) {
    throw new DriveFailure(`${label}: a file was written, changed or removed`);
  }
  return cwd;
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
    await suggest(off, null, { out: "skipped: not configured\n" }, url);
    if (requests.length !== 0) throw new DriveFailure("off: unexpected request");
    console.log("stub saw no request\n");
    let cwd = await suggest("both orders agree", url, {
      out: "missing-evidence p=0.7\n",
      err: RECORDS,
    });
    checkRequest("both orders agree", requests, cwd, options);
    reply = "disagreement";
    cwd = await suggest("the orders disagree, each confidently", url, { out: "no class fits\n" });
    checkRequest("the orders disagree", requests, cwd, options);
    reply = null;
    cwd = await suggest("the provider answers 503", url, { out: "skipped: HTTP 503\n" });
    checkRequest("the provider answers 503", requests, cwd, options);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
