// A stub `gh` for the tracker tests (#127): one GitHub "world" in `state.json` (issues with labels,
// repository labels, a Project with Status, Priority and Size), served to both adapters. Every
// call is recorded in `state.calls`; a call the stub does not know fails, so a test sees every new
// GitHub call. `installStubGh(world)` puts it first on `PATH` for the test process.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const flag = (args, name) => args[args.indexOf(name) + 1];

function out(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
  return 0;
}

function fail(text) {
  process.stderr.write(`${text}\n`);
  return 1;
}

/** An issue as `gh … --json <fields>` prints it: only the fields asked for, labels as objects. */
function pick(issue, args) {
  const shown = { ...issue, labels: issue.labels.map((name) => ({ name })) };
  return Object.fromEntries(
    flag(args, "--json")
      .split(",")
      .map((key) => [key, shown[key]]),
  );
}

const option = (name) => (name === null || name === undefined ? null : { name });

function projectNode(state, item) {
  const issue = state.issues[item.number] ?? { state: "OPEN", title: `other ${item.number}` };
  const repo = item.repo ?? state.repo;
  return {
    id: `I${item.number}`,
    content: {
      number: item.number,
      state: issue.state,
      title: issue.title,
      repository: { nameWithOwner: repo },
    },
    status: option(item.status),
    priority: option(item.priority),
    size: option(item.size),
  };
}

function graphql(state, args) {
  const query = args.find((a) => a.startsWith("query=")) ?? "";
  if (query.includes("fields(first:")) {
    const fields = Object.entries(state.fields).map(([name, names]) => ({
      id: name,
      name,
      options: names.map((n) => ({ id: n, name: n })),
    }));
    const projectV2 = { id: "PROJECT", fields: { nodes: fields } };
    return out({ data: { repositoryOwner: { projectV2 } } });
  }
  if (query.includes("projectItems")) {
    const n = Number(args.find((a) => a.startsWith("number=")).slice(7));
    const items = state.items.filter(
      (i) => i.number === n && (i.repo ?? state.repo) === state.repo,
    );
    const nodes = items.map((i) => ({
      id: `I${n}`,
      project: { number: state.project },
      status: option(i.status),
    }));
    return out({ data: { repository: { issue: { projectItems: { nodes } } } } });
  }
  const nodes = state.items.map((item) => projectNode(state, item));
  const items = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
  return out({ data: { repositoryOwner: { projectV2: { items } } } });
}

/** `api repos/<repo>/issues/<n>/labels[/<name>] --method POST|DELETE`. */
function labelsApi(state, args) {
  const match = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels(?:\/(.+))?$/.exec(args[1]);
  const issue = match && state.issues[match[1]];
  if (!issue) return fail(`stub gh: unknown api call ${args.join(" ")}`);
  if (flag(args, "--method") === "POST") {
    const name = flag(args, "-f").replace(/^labels\[\]=/, "");
    if (!issue.labels.includes(name)) issue.labels.push(name);
    return out([]);
  }
  const name = decodeURIComponent(match[2] ?? "");
  if (!issue.labels.includes(name)) return fail("gh: Label does not exist (HTTP 404)");
  issue.labels = issue.labels.filter((label) => label !== name);
  return out([]);
}

/**
 * `issue close`: closes the issue, or, with the world switch `closeFails: { closes, error,
 * viewError }`, exits 1 with `error`, closing the issue first when `closes` (GitHub closed it
 * meanwhile, #268); with `viewError`, every later `issue view` fails with it.
 */
function closeIssue(state, issue) {
  const failure = state.closeFails;
  if (!failure || failure.closes) issue.state = "CLOSED";
  if (failure?.viewError) state.viewFails = failure.viewError;
  return failure ? fail(failure.error) : 0;
}

/**
 * After a read (`issue view` or `issue list`): with the world switch `labelGoes: { number, label,
 * after }`, the `after`-th read is the last that shows `label` on issue `number`; then it is gone
 * (another process's `DELETE` of a status change in flight, #314).
 */
function afterRead(state) {
  const goes = state.labelGoes;
  if (!goes || --goes.after > 0) return;
  const issue = state.issues[goes.number];
  issue.labels = issue.labels.filter((name) => name !== goes.label);
  delete state.labelGoes;
}

function listIssues(state, args) {
  const label = args.includes("--label") ? flag(args, "--label") : null;
  const open = Object.values(state.issues).filter((i) => i.state === "OPEN");
  const listed = open.filter((i) => label === null || i.labels.includes(label));
  return out(listed.map((i) => pick(i, args)));
}

function readIssues(state, verb, args) {
  const code = verb === "view" ? out(pick(state.issues[args[2]], args)) : listIssues(state, args);
  afterRead(state);
  return code;
}

function issueCall(state, verb, args) {
  const issue = state.issues[args[2]];
  if (verb === "view" && state.viewFails) return fail(state.viewFails);
  if (verb === "close" && issue) return closeIssue(state, issue);
  if ((verb === "view" && issue) || verb === "list") return readIssues(state, verb, args);
  return fail(`stub gh: unknown issue call ${args.join(" ")}`);
}

function projectCall(state, verb, args) {
  if (verb === "item-add") {
    const number = Number(/\/issues\/(\d+)$/.exec(flag(args, "--url"))[1]);
    state.items.push({ number, status: null, priority: null, size: null });
    return out({ id: `I${number}` });
  }
  const item = state.items.find((i) => `I${i.number}` === flag(args, "--id"));
  item[flag(args, "--field-id").toLowerCase()] = flag(args, "--single-select-option-id");
  return out({});
}

function labelCall(state, verb, args) {
  if (verb === "list") return out(state.labels.map((name) => ({ name })));
  if (!state.labels.includes(args[2])) state.labels.push(args[2]);
  return 0;
}

const HANDLERS = {
  issue: issueCall,
  project: projectCall,
  label: labelCall,
  api: (state, verb, args) => (verb === "graphql" ? graphql(state, args) : labelsApi(state, args)),
};

/** The recorded form of a call: `issue list`, `api graphql`, `api DELETE …/labels/status:ready`. */
function callName(args) {
  if (args[0] !== "api" || args[1] === "graphql") return args.slice(0, 2).join(" ");
  return `api ${flag(args, "--method")} ${args[1]}`;
}

/** Runs one stub call against the `state.json` in `dir`; returns the exit code. */
export function runStub(args, dir) {
  const file = join(dir, "state.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.calls.push(callName(args));
  const handler = HANDLERS[args[0]];
  const code = handler ? handler(state, args[1], args) : fail(`stub gh: unknown call ${args[0]}`);
  writeFileSync(file, JSON.stringify(state));
  return code;
}

/**
 * Puts a stub `gh` serving `world` first on this process's `PATH`. Returns `state()` (the world
 * now), `edit(fn)`, `calls()` and `restore()`.
 */
export function installStubGh(world) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-stub-gh-"));
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify({ calls: [], ...world }));
  const self = new URL(import.meta.url).href;
  const run = `process.exitCode = m.runStub(process.argv.slice(2), ${JSON.stringify(dir)})`;
  const script = `#!/usr/bin/env node\nimport(${JSON.stringify(self)}).then((m) => { ${run}; });\n`;
  writeFileSync(join(dir, "gh"), script);
  chmodSync(join(dir, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  const state = () => JSON.parse(readFileSync(file, "utf8"));
  return {
    state,
    edit(fn) {
      const now = state();
      fn(now);
      writeFileSync(file, JSON.stringify(now));
    },
    calls: () => state().calls,
    restore() {
      process.env.PATH = path;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const issue = (number, title, state, labels) => ({
  number,
  title,
  state,
  labels,
  url: `https://github.com/example/app/issues/${number}`,
});

/**
 * The world both adapters see in the tests: the same five issues of `example/app` as labels and
 * as Project items (#5 closed and Done), plus a board item of another repository.
 */
export function trackerWorld() {
  return {
    repo: "example/app",
    project: 1,
    fields: {
      Status: ["Backlog", "Ready", "In progress", "In review", "Done"],
      Priority: ["P0", "P1", "P2"],
      Size: ["XS", "S", "M", "L", "XL"],
    },
    issues: {
      1: issue(1, "one", "OPEN", ["status:ready", "priority:p1", "size:s", "process"]),
      2: issue(2, "two", "OPEN", ["status:in-progress", "priority:p0", "size:m"]),
      3: issue(3, "three", "OPEN", []),
      4: issue(4, "four", "OPEN", ["status:ready", "priority:p0", "size:xs"]),
      5: issue(5, "five", "CLOSED", ["status:in-review"]),
    },
    items: [
      { number: 1, status: "Ready", priority: "P1", size: "S" },
      { number: 2, status: "In progress", priority: "P0", size: "M" },
      { number: 3, status: "Backlog", priority: null, size: null },
      { number: 4, status: "Ready", priority: "P0", size: "XS" },
      { number: 5, status: "Done", priority: null, size: null },
      { number: 9, repo: "example/other", status: "Ready", priority: "P0", size: null },
    ],
    labels: ["process", "status:ready", "status:in-progress", "priority:p0", "priority:p1"].concat([
      "size:s",
      "size:m",
      "size:xs",
    ]),
  };
}

/** A policy of `example/app` with `adapter` (the Project is `example`'s number 1). */
export function trackerPolicy(adapter) {
  return {
    board: { owner: "example", number: 1, repo: "example/app" },
    tracker: { adapter },
  };
}
