// The ticket commands end to end: `node tools/ticket.mjs …` in scratch repos against a stub `gh`.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { textHash } from "../../lib/evidence-bundle.mjs";
import { loadPolicy } from "../../lib/policy.mjs";
import { SECTIONS, body } from "../body-fixture.mjs";
import { normaliseCriteria } from "../criteria.mjs";

/** The hash `start` freezes for a body (frozen-criteria.mjs). */
const criteriaHash = (text) => textHash(normaliseCriteria(text));

// A stub `gh` for scratch repos: answers from `state.json` next to it, writes Status changes back,
// and fails on any call it does not know, so a test sees every new GitHub call.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "calls.log"), args.join(" ") + "\\n");
const flag = (name) => args[args.indexOf(name) + 1];
const out = (value) => {
  process.stdout.write(JSON.stringify(value) + "\\n");
  process.exit(0);
};
// Only the fields asked for with --json, as gh answers: a field the tool forgets to request is absent.
const pick = (record) =>
  Object.fromEntries(flag("--json").split(",").map((key) => [key, record[key]]));
const [group, verb] = args;
if (group === "issue" && verb === "view") {
  const issue = state.issues[args[2]];
  if (issue) out(pick(issue));
}
if (group === "issue" && verb === "list") {
  if (!args.includes("--label")) {
    out(Object.values(state.issues).filter((i) => i.state === "OPEN").map(pick));
  }
  out(flag("--label") === "main-red" ? state.red.map(pick) : []);
}
if (group === "issue" && verb === "comment") {
  const body = fs.readFileSync(flag("--body-file"), "utf8");
  (state.comments ??= []).push({ issue: Number(args[2]), body });
  fs.writeFileSync(file, JSON.stringify(state));
  out({});
}
// REST comments of an issue (\`issueComments\`), one \`--jq\` line \`{ user: { login, type }, body }\`
// each: a comment \`issue comment\` wrote is by the ambient login \`state.login\` (the scratch
// policy's shared identity, a \`User\`); a test may store another \`user\` with a comment.
const comments = /^repos\\/[^/]+\\/[^/]+\\/issues\\/(\\d+)\\/comments/.exec(args[2] ?? "");
if (group === "api" && verb === "--paginate" && comments) {
  const own = (state.comments ?? []).filter((c) => c.issue === Number(comments[1]));
  const ambient = { login: state.login ?? null, type: "User" };
  const line = (c) => JSON.stringify({ user: c.user ?? ambient, body: c.body }) + "\\n";
  process.stdout.write(own.map(line).join(""));
  process.exit(0);
}
// The ambient login (\`ambientLogin\`), when the test set one.
if (group === "api" && verb === "user" && state.login) {
  process.stdout.write(state.login + "\\n");
  process.exit(0);
}
// The stub knows no PR: \`pr create\` keeps its body in \`pr-body.md\`, then fails below.
if (group === "pr" && verb === "create") {
  fs.copyFileSync(flag("--body-file"), path.join(__dirname, "pr-body.md"));
}
if (group === "pr" && verb === "list") {
  out(flag("--state") === "merged" ? ((state.merged ?? {})[flag("--head")] ?? []) : (state.prs ?? []));
}
if (group === "project" && verb === "item-edit") {
  const item = state.items.find((i) => "I" + i.number === flag("--id"));
  item.status = flag("--single-select-option-id");
  fs.writeFileSync(file, JSON.stringify(state));
  out({});
}
if (group === "api" && verb === "graphql") {
  const query = args.find((a) => a.startsWith("query=")) ?? "";
  if (query.includes("fields(first:")) {
    const field = (id, name, names) => ({ id, name, options: names.map((n) => ({ id: n, name: n })) });
    const status = field("STATUS", "Status", ["Backlog", "Ready", "In progress", "In review", "Done"]);
    const priority = field("PRIORITY", "Priority", ["P0", "P1", "P2"]);
    const nodes = [status, priority];
    out({ data: { repositoryOwner: { projectV2: { id: "PROJECT", fields: { nodes } } } } });
  }
  const node = (i) => ({
    id: "I" + i.number,
    content: { number: i.number, state: state.issues[i.number].state, title: state.issues[i.number].title,
      repository: { nameWithOwner: state.repo } },
    status: i.status ? { name: i.status } : null,
    priority: null,
  });
  if (query.includes("projectItems")) {
    const n = Number(args.find((a) => a.startsWith("number=")).slice(7));
    const items = state.items.filter((i) => i.number === n);
    const nodes = items.map((i) => ({ id: "I" + n, project: { number: state.project }, status: node(i).status }));
    out({ data: { repository: { issue: { projectItems: { nodes } } } } });
  }
  const page = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: state.items.map(node) };
  out({ data: { repositoryOwner: { projectV2: { items: page } } } });
}
process.stderr.write("stub gh: unexpected call: " + args.join(" ") + "\\n");
process.exit(1);
`;

// A stub product bundle (`tools/vendor/aletha.mjs`) for the real launcher in a scratch repo: logs
// its arguments to `gate-calls.log` and answers with `gate-stub.json` (`{ stdout, code }`), both in
// the scratch directory, outside the repo, so switching answers leaves the tree clean. `usage`
// logs to `usage-calls.log` and answers with `usage-stub.json` (`{ file, line, stderr, code }`,
// exit 0 without it): `line` is appended to `file` in the working directory, as `usage record`
// appends to the usage file. `evidence` goes to the real bundle beside it (`tools/evidence.mjs`
// hands `run`, `rerun` and `summary` to it, #402); imported only then, since the stub answers
// every other call itself.
const STUB_BUNDLE = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const dir = new URL("../../../", import.meta.url);
const args = process.argv.slice(2).join(" ") + "\\n";
if (process.argv[2] === "evidence") {
  await import("./aletha-product.mjs");
} else if (process.argv[2] === "usage") {
  appendFileSync(new URL("usage-calls.log", dir), args);
  const answer = new URL("usage-stub.json", dir);
  const stub = existsSync(answer) ? JSON.parse(readFileSync(answer, "utf8")) : { code: 0 };
  if (stub.line !== undefined) appendFileSync(stub.file, stub.line + "\\n");
  process.stderr.write(stub.stderr ?? "");
  process.exitCode = stub.code;
} else if (args.endsWith(" --phase exec\\n")) {
  // The second of the plain gate's two runs (launch.mjs, #670): a report that is only its verdict,
  // so the merged report is the answer of the first run, \`--phase static\`.
  process.stdout.write("gate: GREEN\\n");
} else {
  appendFileSync(new URL("gate-calls.log", dir), args);
  const { stdout, code } = JSON.parse(readFileSync(new URL("gate-stub.json", dir), "utf8"));
  process.stdout.write(stdout);
  process.exitCode = code;
}
`;

/** Git with no global or system config, the stub `gh` in `bin` first on PATH. */
function scratchEnv(bin) {
  return {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    HOME: process.env.HOME,
    NO_COLOR: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    // Never the owner's App config: a scratch policy that says "app" must refuse, not mint.
    ALETHA_APP_CONFIG: "/nonexistent/agent-app.json",
  };
}

/** The stub's state before any test edits it. */
function initialState(policy) {
  return {
    repo: policy.board.repo,
    project: policy.board.number,
    issues: {},
    items: [],
    red: [],
  };
}

/** Builds the scratch fixture of `scratchRepo` in `dir`: `repo/`, `origin.git/` and `bin/`. */
function buildScratch(dir, { oldJudge, pnpm, bundle }) {
  const repo = join(dir, "repo");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const source = join(import.meta.dirname, "..", "..", "..");
  const skip = /[\\/]fixtures$|\.test\.mjs$/;
  cpSync(join(source, "tools"), join(repo, "tools"), {
    recursive: true,
    filter: (path) => !skip.test(path),
  });
  // This repo's policy with the identity and tracker the stub gh models (the shared login, Project
  // items), whatever this repo itself selects.
  const repoPolicy = JSON.parse(readFileSync(join(source, ".aletha", "policy.json"), "utf8"));
  const scratchPolicy = {
    ...repoPolicy,
    identity: { agent: "shared" },
    tracker: { adapter: "github-project" },
  };
  mkdirSync(join(repo, ".aletha"), { recursive: true });
  writeFileSync(
    join(repo, ".aletha", "policy.json"),
    `${JSON.stringify(scratchPolicy, null, 2)}\n`,
  );
  const env = scratchEnv(bin);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  initScratchGit({ cwd: repo, env, quiet: true, branch: "main" });
  git("config", "user.name", "probe");
  git("config", "user.email", "probe@example.invalid");
  const bundleModule = join(repo, "tools", "lib", "evidence-bundle.mjs");
  const current = readFileSync(bundleModule, "utf8");
  if (oldJudge) writeFileSync(bundleModule, "// the judge before frozen proof criteria\n");
  if (pnpm) {
    writeFileSync(join(repo, "package.json"), '{ "name": "scratch", "private": true }\n');
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    execFileSync("pnpm", ["install", "--prefer-offline"], { cwd: repo, env, stdio: "ignore" });
  }
  if (bundle) {
    const vendor = join(repo, "tools", "vendor");
    renameSync(join(vendor, "aletha.mjs"), join(vendor, "aletha-product.mjs"));
    writeFileSync(join(vendor, "aletha.mjs"), STUB_BUNDLE);
  }
  git("add", "-A");
  git("commit", "-qm", "main");
  if (oldJudge) writeFileSync(bundleModule, current);
  const origin = join(dir, "origin.git");
  initScratchGit({ cwd: dir, env, target: origin, bare: true, quiet: true, branch: "main" });
  git("remote", "add", "origin", origin);
  git("push", "-q", "origin", "main");
  git("fetch", "-q", "origin");
  writeFileSync(join(bin, "gh"), STUB_GH);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(bin, "state.json"), JSON.stringify(initialState(loadPolicy(repo))));
}

/** The scratch fixture at `dir`, as its tests use it. */
function scratchAt(dir) {
  const repo = join(dir, "repo");
  const bin = join(dir, "bin");
  const policy = loadPolicy(repo);
  const env = scratchEnv(bin);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  const state = initialState(policy);
  const save = () => writeFileSync(join(bin, "state.json"), JSON.stringify(state));
  const node = (script, args) =>
    spawnSync(process.execPath, [join(repo, "tools", script), ...args], {
      cwd: repo,
      encoding: "utf8",
      env,
    });
  return {
    repo,
    prefix: policy.branchPrefix,
    git,
    /** Applies `edit` to the stub's state (re-read, so Status changes made by tools persist). */
    state(edit) {
      Object.assign(state, JSON.parse(readFileSync(join(bin, "state.json"), "utf8")));
      edit(state);
      save();
    },
    ticket: (...args) => node("ticket.mjs", args),
    /** `node <cwd>/tools/ticket.mjs <args>` in `cwd`, a worktree of the scratch repo. */
    ticketIn: (cwd, ...args) =>
      spawnSync(process.execPath, [join(cwd, "tools", "ticket.mjs"), ...args], {
        cwd,
        encoding: "utf8",
        env,
      }),
    evidence: (...args) => node("evidence.mjs", args),
    /** The stub bundle's next answers: `stdout` and exit `code` (`STUB_BUNDLE`). */
    gate: (stdout, code) =>
      writeFileSync(join(dir, "gate-stub.json"), JSON.stringify({ stdout, code })),
    /** The stub bundle's calls so far, one line of arguments each. */
    gateCalls: () => readFileSync(join(dir, "gate-calls.log"), "utf8").trimEnd().split("\n"),
    /** The stub bundle's next `usage` answer (`STUB_BUNDLE`). */
    usage: (answer) => writeFileSync(join(dir, "usage-stub.json"), JSON.stringify(answer)),
    /** The stub bundle's `usage` calls so far, one line of arguments each. */
    usageCalls: () => readFileSync(join(dir, "usage-calls.log"), "utf8").trimEnd().split("\n"),
    /** `node --input-type=module -e <code>` in the scratch repo. */
    module: (code) =>
      spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: repo,
        encoding: "utf8",
        env,
      }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Templates of `scratchRepo` by option set, each built on first use. */
const scratchTemplates = new Map();
afterAll(() => {
  for (const template of scratchTemplates.values()) {
    rmSync(template, { recursive: true, force: true });
  }
});

/**
 * A scratch clone of this repo's `tools/` (the vendored bundles included) and policy with a bare
 * `origin` and the stub `gh` first on PATH. `oldJudge`: origin/main's evidence-bundle module
 * predates `criteria.json` (its working tree copy is the current one, uncommitted). `pnpm`: main
 * also holds a dependency-free `package.json` with its `pnpm-lock.yaml` and ignores
 * `node_modules/`, so `pnpm install --frozen-lockfile` passes in its checkouts. `bundle`: main holds
 * `STUB_BUNDLE` as the vendored bundle the real launcher runs, the real one beside it as
 * `aletha-product.mjs`. Git reads no global or system config.
 *
 * Option sets used by several tests are built once into a template and cloned per test. `pnpm`
 * and `oldJudge` are built per test: pnpm's workspace state in `node_modules` names the absolute
 * path it was installed at, and `oldJudge` serves one test only.
 */
function scratchRepo({ oldJudge = false, pnpm = false, bundle = false } = {}) {
  if (oldJudge || pnpm) {
    const dir = mkdtempSync(join(tmpdir(), "aletha-scratch-"));
    buildScratch(dir, { oldJudge, pnpm, bundle });
    return scratchAt(dir);
  }
  let template = scratchTemplates.get(bundle);
  if (template === undefined) {
    template = mkdtempSync(join(tmpdir(), "aletha-scratch-template-"));
    buildScratch(template, { oldJudge, pnpm, bundle });
    scratchTemplates.set(bundle, template);
  }
  const dir = mkdtempSync(join(tmpdir(), "aletha-scratch-"));
  cpSync(template, dir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
  const scratch = scratchAt(dir);
  // The template's origin is its own `origin.git`: the copy pushes to and fetches from its own,
  // and its last fetch names it, as a build in `dir` would have.
  scratch.git("remote", "set-url", "origin", join(dir, "origin.git"));
  const fetched = join(dir, "repo", ".git", "FETCH_HEAD");
  writeFileSync(fetched, readFileSync(fetched, "utf8").replaceAll(template, dir));
  // The copy's files have new inodes: one refresh, or every later git call hashes the tree again.
  scratch.git("update-index", "-q", "--refresh");
  return scratch;
}

function scratchIssue(n, overrides = {}) {
  return {
    number: n,
    title: `probe ${n}`,
    body: body(),
    state: "OPEN",
    url: `https://example.invalid/issues/${n}`,
    labels: [],
    author: { is_bot: false, login: "AlxBiermann" },
    ...overrides,
  };
}

describe("coverage --root in a scratch repo", () => {
  it("fails a missing criteria.json whatever origin/main's bundle module names, and names start", () => {
    for (const oldJudge of [false, true]) {
      const scratch = scratchRepo({ oldJudge });
      try {
        scratch.state((s) => (s.issues[7] = scratchIssue(7)));
        scratch.git("checkout", "-qb", `${scratch.prefix}7-probe`);
        scratch.git("add", "-A");
        scratch.git("commit", "-qm", "branch", "--allow-empty");
        for (const id of ["P1", "P2"]) {
          expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
        }
        const result = scratch.ticket("coverage");
        expect(result.stderr).toContain("#7 has no frozen proof criteria");
        expect(result.stderr).toContain("next: freeze them: node tools/ticket.mjs start 7");
        expect(result.status).toBe(1);
      } finally {
        scratch.cleanup();
      }
    }
  });
});

describe("start and ship against a stub gh", () => {
  it("freezes on start, lists resumed commits, trusts only CI main-red, records changes", () => {
    const scratch = scratchRepo();
    const { git, ticket, prefix } = scratch;
    const criteriaFile = (n) =>
      join(scratch.repo, ".aletha", "evidence", String(n), "criteria.json");
    try {
      // A branch of #8 that exists only on origin, with two commits and no criteria.json.
      git("checkout", "-qb", `${prefix}8-old`);
      for (const name of ["one", "two"]) {
        writeFileSync(join(scratch.repo, `${name}.txt`), name);
        git("add", `${name}.txt`);
        git("commit", "-qm", `feat: ${name}`);
      }
      git("push", "-q", "origin", `${prefix}8-old`);
      git("checkout", "-q", "main");
      git("branch", "-qD", `${prefix}8-old`);
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.issues[8] = scratchIssue(8);
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "In progress" },
        ];
      });

      const resumed = ticket("start", "8");
      expect(resumed.stderr).toBe("");
      expect(resumed.status).toBe(0);
      // The notice lists the branch as it was resumed, before start's freeze commit.
      expect(git("log", "-1", "--format=%s").trim()).toBe(
        "chore(evidence): #8 freeze proof criteria",
      );
      const log = git("log", "--format=%h %s", "origin/main..HEAD~1").trim().split("\n");
      expect(resumed.stdout).toContain(
        `branch: ${prefix}8-old\nresuming ${prefix}8-old: 2 commits not on main\n  ${log[0]}\n  ${log[1]}\ncriteria frozen now: `,
      );
      expect(resumed.stdout.indexOf("criteria frozen now")).toBeLessThan(
        resumed.stdout.indexOf("# probe 8"),
      );
      expect(log.map((line) => line.replace(/^\S+ /, ""))).toEqual(["feat: two", "feat: one"]);
      expect(JSON.parse(readFileSync(criteriaFile(8), "utf8")).hash).toBe(criteriaHash(body()));

      scratch.state((s) => (s.items[1].status = "Done"));
      const fresh = ticket("start", "7");
      expect(fresh.stderr).toBe("");
      expect(fresh.status).toBe(0);
      expect(fresh.stdout).not.toContain("resuming");
      expect(fresh.stdout).toContain("criteria frozen now: ");
      expect(git("log", "-1", "--format=%s").trim()).toBe(
        "chore(evidence): #7 freeze proof criteria",
      );
      expect(git("status", "--porcelain")).toBe("");
      const frozen = readFileSync(criteriaFile(7), "utf8");
      expect(JSON.parse(frozen)).toMatchObject({
        issue: 7,
        hash: criteriaHash(body()),
        changes: [],
      });

      // A self-labelled main-red issue blocks nothing and lifts nothing; a CI-filed one refuses.
      const red = scratchIssue(9, { labels: [{ name: "main-red" }] });
      scratch.state((s) => {
        s.issues[9] = red;
        s.items.push({ number: 9, status: "Backlog" });
        s.red = [red];
      });
      const again = ticket("start", "7");
      expect(again.status).toBe(0);
      expect(again.stdout).toContain(`resuming ${prefix}7-probe-7: 1 commit not on main`);
      expect(again.stdout).toContain("criteria frozen ");
      expect(readFileSync(criteriaFile(7), "utf8")).toBe(frozen);
      expect(ticket("start", "9").stderr).toContain('#9: status is "Backlog"');
      scratch.state((s) => {
        const ci = { is_bot: true, login: "app/github-actions" };
        s.issues[9].author = ci;
        s.red[0].author = ci;
      });
      // The CI-filed label lifts the Ready rule for #9 itself (WIP refuses it here, not its status),
      // once tickets beside #7 fill this repo's limit.
      const limit = loadPolicy(scratch.repo).wip.maxInProgress;
      const beside = Array.from({ length: limit - 1 }, (_, i) => 100 + i);
      scratch.state((s) => {
        for (const number of beside) {
          s.issues[number] = scratchIssue(number);
          s.items.push({ number, status: "In progress" });
        }
      });
      const lifted = ticket("start", "9");
      expect(lifted.stderr).not.toContain('status is "Backlog"');
      const held = [7, ...beside].map((number) => `#${number}`).join(", ");
      expect(lifted.stderr).toContain(`WIP limit ${limit} reached: ${held} in progress`);
      scratch.state((s) => {
        for (const number of beside) delete s.issues[number];
        s.items = s.items.filter((item) => !beside.includes(item.number));
      });
      const blocked = ticket("start", "7");
      expect(blocked.stderr).toContain("main is red (#9");
      expect(blocked.status).toBe(1);
      scratch.state((s) => (s.red = []));

      // ship: changed criteria refuse without the flag; with it the evidence commit records them.
      for (const id of ["P1", "P2"]) {
        expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
      }
      const sharper = SECTIONS["Proof criteria"].replace("names", "links");
      scratch.state((s) => (s.issues[7].body = body({ "Proof criteria": sharper })));
      const refused = ticket("ship");
      expect(refused.stderr).toContain("the proof criteria of #7 changed after start");
      expect(refused.stderr).toContain('ship --criteria-changed "<reason>"');
      expect(refused.status).toBe(1);

      const reason = "P1 names the link check";
      const shipped = ticket("ship", "--criteria-changed", reason);
      expect(shipped.stdout).toContain(
        `ship: criteria change recorded in .aletha/evidence/7/criteria.json: ${reason}`,
      );
      // No pre-push hook in the scratch repo: ship runs the gate itself, which is red there.
      expect(shipped.stderr).toContain("ticket ship: gate is red");
      expect(git("show", "--name-only", "--format=%s", "HEAD")).toContain(
        "chore(evidence): #7\n\n.aletha/evidence/7/criteria.json\n",
      );
      const record = JSON.parse(readFileSync(criteriaFile(7), "utf8"));
      expect(record.changes).toEqual([
        {
          at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          hash: criteriaHash(body({ "Proof criteria": sharper })),
          reason,
        },
      ]);
      const covered = ticket("coverage");
      expect(covered.stdout).toContain(
        `coverage: proof criteria are changed after start: ${reason}`,
      );
      expect(covered.status).toBe(0);

      // A frozen record deleted on the branch is never frozen again from the edited issue.
      git("rm", "-q", ".aletha/evidence/7/criteria.json");
      git("commit", "-qm", "chore: drop the frozen criteria");
      const refrozen = ticket("start", "7");
      expect(refrozen.stderr).toContain(
        ".aletha/evidence/7/criteria.json was frozen on this branch and deleted in",
      );
      expect(refrozen.stderr).toContain("restore it: git checkout ");
      expect(refrozen.status).toBe(1);
    } finally {
      scratch.cleanup();
    }
  });
});

describe("overlap against a stub gh", () => {
  it("next skips and start refuses an overlapping ticket; --allow-overlap starts it and comments", () => {
    const scratch = scratchRepo();
    const { git, ticket, prefix } = scratch;
    const scoped = (n, scope) => scratchIssue(n, { body: body({ Scope: scope }) });
    const world = () =>
      JSON.parse(readFileSync(join(scratch.repo, "..", "bin", "state.json"), "utf8"));
    try {
      scratch.state((s) => {
        s.issues[7] = scoped(7, "- `tools/ticket.mjs`");
        s.issues[8] = scoped(8, "- `docs/x.md`");
        s.issues[20] = scoped(20, "- `tools/**`");
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "Ready" },
          { number: 20, status: "In review" },
        ];
        const pr = { number: 21, url: "https://example.invalid/pull/21" };
        s.prs = [{ ...pr, headRefName: `${prefix}20-x` }];
      });
      const conflict =
        "#20 (In review, https://example.invalid/pull/21) on `tools/ticket.mjs` ∩ `tools/**`";

      const next = ticket("next");
      expect(next.stderr).toBe("");
      expect(next.stdout).toBe(
        `skip #7 probe 7: Scope overlaps ${conflict}\n#8 probe 8\nstart: node tools/ticket.mjs start 8\n`,
      );

      const refused = ticket("start", "7");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toBe(
        [
          "ticket start: #7's Scope overlaps work in flight:",
          `  ${conflict}`,
          'next: wait until those tickets merge (or are parked with block), or pick another ticket: node tools/ticket.mjs next; to start anyway: node tools/ticket.mjs start 7 --allow-overlap "<reason>"',
          "",
        ].join("\n"),
      );
      // A refusal changes nothing: no branch, no status, no comment.
      expect(git("branch", "--list", `${prefix}7-*`)).toBe("");
      expect(world().items[0].status).toBe("Ready");
      expect(world().comments ?? []).toEqual([]);
      // A reason of only whitespace is no reason.
      const blank = ticket("start", "7", "--allow-overlap", " \n\t ");
      expect(blank.status).toBe(1);
      expect(blank.stderr).toMatch(/^ticket start: --allow-overlap needs a value\n/);
      expect(world().items[0].status).toBe("Ready");

      const forced = ticket("start", "7", "--allow-overlap", " the owner wants\nboth today ");
      expect(forced.stderr).toBe("");
      expect(forced.status).toBe(0);
      const comment = [
        "Started with overlapping Scope: #20 `tools/ticket.mjs` ∩ `tools/**`",
        "Reason: the owner wants both today",
      ].join("\n");
      expect(forced.stdout).toContain(`${comment}\n`);
      expect(world().comments).toEqual([{ issue: 7, body: comment }]);
      expect(world().items[0].status).toBe("In progress");

      // #7 is in flight now: a Ready ticket on its files is skipped (shared against plain counts),
      // and with nothing left `next` refuses.
      scratch.state((s) => (s.issues[8] = scoped(8, "- `tools/ticket.mjs` shared: one row")));
      const none = ticket("next");
      expect(none.status).toBe(1);
      expect(none.stdout).toBe(
        `skip #8 probe 8: Scope overlaps #7 (In progress, no PR) on \`tools/ticket.mjs\` ∩ \`tools/ticket.mjs\`; ${conflict}\n`,
      );
      expect(none.stderr).toBe(
        [
          "ticket next: every Ready ticket with closed blockers overlaps work in flight (skipped: #8)",
          'next: wait until the tickets in flight named above merge, or start one anyway: node tools/ticket.mjs start <N> --allow-overlap "<reason>"',
          "",
        ].join("\n"),
      );
    } finally {
      scratch.cleanup();
    }
  });
});

describe("blocker states against a stub gh", () => {
  it("next and start judge a tracked blocker from the tracker items and look up only an untracked one", () => {
    const scratch = scratchRepo();
    const { ticket } = scratch;
    const blocked = (n, list) => scratchIssue(n, { body: body({ "Blocked by": list }) });
    // The blocker lookups `gh issue view <n> --json state`, without the repo argument.
    const views = () =>
      readFileSync(join(scratch.repo, "..", "bin", "calls.log"), "utf8")
        .split("\n")
        .filter((line) => /^issue view (4|5|6) /.test(line))
        .map((line) => line.replace(/ -R \S+/, ""));
    try {
      scratch.state((s) => {
        s.issues[3] = blocked(3, "#4");
        s.issues[4] = scratchIssue(4);
        s.issues[5] = scratchIssue(5, { state: "CLOSED" });
        s.issues[6] = scratchIssue(6, { state: "CLOSED" });
        s.issues[7] = blocked(7, "#5, #6");
        // #4 (open) and #5 (closed) are tracked; #6 is not.
        s.items = [
          { number: 3, status: "Ready" },
          { number: 4, status: "Backlog" },
          { number: 5, status: "Done" },
          { number: 7, status: "Ready" },
        ];
      });

      const next = ticket("next");
      expect(next.stderr).toBe("");
      expect(next.stdout).toBe("#7 probe 7\nstart: node tools/ticket.mjs start 7\n");
      expect(views()).toEqual(["issue view 6 --json state"]);

      // The rejecting case: the open tracked blocker #4 still blocks, read from the items.
      const refused = ticket("start", "3");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/^ticket start: #3 is blocked by open #4\n/);
      expect(views()).toHaveLength(1);

      const started = ticket("start", "7");
      expect(started.stderr).toBe("");
      expect(started.status).toBe(0);
      expect(views()).toEqual(["issue view 6 --json state", "issue view 6 --json state"]);
    } finally {
      scratch.cleanup();
    }
  });
});

describe("start --worktree against a stub gh", () => {
  it("adds <repo>-worktrees/<N> on the branch, resumes it, refuses what is not its own, and ship removes it", () => {
    const scratch = scratchRepo({ pnpm: true });
    const { git, ticket, prefix } = scratch;
    // A symlinked worktrees directory: git spells the worktree by its real path.
    const trees = join(realpathSync(dirname(scratch.repo)), "trees-real");
    mkdirSync(trees);
    symlinkSync(trees, join(dirname(scratch.repo), "repo-worktrees"));
    const dir = join(trees, "7");
    const branch = `${prefix}7-probe-7`;
    const inDir = (...args) => git("-C", dir, ...args);
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.issues[8] = scratchIssue(8);
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "Ready" },
        ];
      });
      const added = ticket("start", "7", "--worktree");
      expect(added.stderr).toBe("");
      expect(added.status).toBe(0);
      expect(added.stdout).toContain(`start: adding the worktree ${dir}\n`);
      expect(added.stdout).toContain(`branch: ${prefix}7-probe-7\ncriteria frozen now: `);
      expect(added.stdout.trimEnd().split("\n").slice(-2)).toEqual([
        `worktree: ${dir}`,
        `next: cd ${dir} && <omp|claude>`,
      ]);
      expect(inDir("branch", "--show-current").trim()).toBe(`${prefix}7-probe-7`);
      expect(inDir("status", "--porcelain")).toBe("");
      expect(existsSync(join(dir, "node_modules"))).toBe(true);
      // The main checkout stays on main and clean.
      expect(git("branch", "--show-current").trim()).toBe("main");
      expect(git("status", "--porcelain")).toBe("");

      const resumed = ticket("start", "7", "--worktree");
      expect(resumed.status).toBe(0);
      expect(resumed.stdout).toContain(`start: resuming the worktree ${dir}\n`);
      expect(resumed.stdout).toContain(`resuming ${prefix}7-probe-7: 1 commit not on main`);

      const plain = ticket("start", "7");
      expect(plain.stderr).toContain(`ticket start: #7 has a worktree at ${dir}\n`);
      expect(plain.stderr).toContain(
        `next: continue there (cd ${dir}), or remove it: git worktree remove ${dir}`,
      );
      expect(plain.status).toBe(1);

      mkdirSync(join(trees, "8"));
      const foreign = ticket("start", "8", "--worktree");
      expect(foreign.stderr).toContain(
        `ticket start: ${join(trees, "8")} exists and is not a worktree of this repository\n`,
      );
      expect(foreign.status).toBe(1);
      expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);

      // After the merge, ship in the worktree marks #7 Done and removes it; a locked one is kept.
      const pr = "https://example.invalid/pull/70";
      scratch.state((s) => {
        s.issues[7].state = "CLOSED";
        s.merged = { [branch]: [{ number: 70, url: pr }] };
      });
      git("worktree", "lock", "--reason", "in use", dir);
      const kept = scratch.ticketIn(dir, "ship");
      expect(kept.status).toBe(0);
      expect(kept.stdout).toContain(
        `merged: ${pr}\nworktree kept: ${dir}: fatal: cannot remove a locked working tree, lock reason: in use`,
      );
      expect(kept.stdout).toContain(`git -C ${realpathSync(scratch.repo)} worktree remove ${dir}`);
      expect(inDir("branch", "--show-current").trim()).toBe(branch);
      git("worktree", "unlock", dir);
      const removed = scratch.ticketIn(dir, "ship");
      expect(removed.stderr).toBe("");
      expect(removed.status).toBe(0);
      expect(removed.stdout).toContain(
        `merged: ${pr}\nworktree removed: ${dir} (branch ${branch} deleted)\n`,
      );
      expect(existsSync(dir)).toBe(false);
      expect(git("branch", "--format=%(refname:short)").trim()).toBe("main");
      expect(git("status", "--porcelain")).toBe("");
      scratch.state((s) => expect(s.items.find((i) => i.number === 7).status).toBe("Done"));
    } finally {
      scratch.cleanup();
    }
  });
});

describe("start identity against a stub gh", () => {
  it("prints the shared line, refuses a bad override and an App without config, rolls back", () => {
    const scratch = scratchRepo();
    const ticketWith = (extra, ...args) =>
      spawnSync(process.execPath, [join(scratch.repo, "tools", "ticket.mjs"), ...args], {
        cwd: scratch.repo,
        encoding: "utf8",
        env: {
          PATH: `${join(scratch.repo, "..", "bin")}${delimiter}${process.env.PATH}`,
          HOME: process.env.HOME,
          NO_COLOR: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          ALETHA_APP_CONFIG: "/nonexistent/agent-app.json",
          ...extra,
        },
      });
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.items = [{ number: 7, status: "Ready" }];
      });
      const shared = scratch.ticket("start", "7");
      expect(shared.stderr).toBe("");
      expect(shared.stdout.split("\n")[0]).toBe(
        'start: acting as the shared login (identity.agent is "shared" in .aletha/policy.json)',
      );
      expect(shared.status).toBe(0);

      const bad = ticketWith({ ALETHA_IDENTITY: "bot" }, "start", "7");
      expect(bad.stderr).toContain('ALETHA_IDENTITY="bot" is not a valid override');
      expect(bad.status).toBe(1);

      const policyFile = join(scratch.repo, ".aletha", "policy.json");
      const policy = JSON.parse(readFileSync(policyFile, "utf8"));
      writeFileSync(policyFile, JSON.stringify({ ...policy, identity: { agent: "app" } }));
      scratch.git("commit", "-qam", "chore: act as the App");
      const app = ticketWith({}, "start", "7");
      expect(app.stdout).toBe("");
      expect(app.stderr).toContain(
        'ticket start: identity.agent is "app", but there is no App config at /nonexistent/agent-app.json',
      );
      expect(app.stderr).toContain("roll back for this invocation with ALETHA_IDENTITY=shared");
      expect(app.status).toBe(1);

      const rollback = ticketWith({ ALETHA_IDENTITY: "shared" }, "start", "7");
      expect(rollback.stderr).toBe("");
      expect(rollback.stdout.split("\n")[0]).toBe(
        'start: acting as the shared login (ALETHA_IDENTITY=shared overrides identity.agent "app")',
      );
      expect(rollback.status).toBe(0);

      // coverage keeps the ambient credentials: no App config needed.
      const coverage = ticketWith({}, "coverage");
      expect(coverage.stderr).not.toContain("App config");
      expect(coverage.stderr).toContain("no evidence for P1, P2 of #7");
    } finally {
      scratch.cleanup();
    }
  });
});

describe("ship runs the product gate through the launcher against a stub gh", () => {
  const RED = "✖ evidence\nno proof\n\n✖ review\nno record\n\ngate: RED (evidence, review)\n";
  // A report as the product printed it before #381: a nested `gate: RED (<id>)` per red row.
  const NESTED =
    "✖ evidence\n✖ evidence\ngate: RED (evidence)\n✖ review\n✖ review\ngate: RED (review)\n\ngate: RED (evidence, review)\n";

  it("refuses a red report and a run without a verdict, and pushes on a green one", () => {
    const scratch = scratchRepo({ bundle: true });
    const { git, ticket, prefix } = scratch;
    const branch = `${prefix}7-probe-7`;
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.items = [{ number: 7, status: "Ready" }];
      });
      expect(ticket("start", "7").status).toBe(0);
      for (const id of ["P1", "P2"]) {
        expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
      }

      scratch.gate(RED, 1);
      const red = ticket("ship");
      expect(red.stdout).toContain(`ship: running the gate\n${RED}`);
      expect(red.stderr).toContain("ticket ship: gate is red\n");
      expect(red.status).toBe(1);

      // The launcher fails closed on an exit 0 without `gate: GREEN`; ship reads no verdict either.
      scratch.gate("✔ evidence\n", 0);
      const silent = ticket("ship");
      expect(silent.stdout).toContain('gate run` exited 0 without "gate: GREEN" as its last line');
      expect(silent.stderr).toContain(
        "ticket ship: gate is red: the run ended without a verdict line\n",
      );
      expect(silent.status).toBe(1);
      expect(git("ls-remote", "origin", branch)).toBe("");

      scratch.gate("✔ evidence\n\ngate: GREEN\n", 0);
      const green = ticket("ship");
      expect(green.stdout).toContain("ship: running the gate\n✔ evidence\n\ngate: GREEN\n");
      expect(green.stdout).toContain(`ship: pushed ${branch}\n`);
      expect(git("ls-remote", "origin", branch)).toContain(git("rev-parse", "HEAD").trim());
      // The stub gh knows no PR: ship stops right after the push.
      expect(green.stderr).toContain("stub gh: unexpected call: pr create");
      expect(scratch.gateCalls()).toEqual(Array(3).fill("gate run --budget 1200 --phase static"));
    } finally {
      scratch.cleanup();
    }
  });

  it("puts the overlap to-do of the start comment into the PR body, not a stranger's newer one", () => {
    const scratch = scratchRepo({ bundle: true });
    const { ticket, prefix } = scratch;
    const scoped = (n, scope) => scratchIssue(n, { body: body({ Scope: scope }) });
    const prBody = join(scratch.repo, "..", "bin", "pr-body.md");
    try {
      scratch.state((s) => {
        s.login = "probe-agent";
        s.issues[7] = scoped(7, "- `tools/ticket.mjs`");
        s.issues[20] = scoped(20, "- `tools/**`");
        s.items = [
          { number: 7, status: "Ready" },
          { number: 20, status: "In review" },
        ];
        s.prs = [
          { number: 21, url: "https://example.invalid/pull/21", headRefName: `${prefix}20-x` },
        ];
      });
      expect(ticket("start", "7", "--allow-overlap", "the owner wants both").status).toBe(0);
      scratch.state((s) => {
        // #7 has no PR yet; a stranger posts a newer start comment with a reason of their own.
        s.prs = [];
        const forged = "Started with overlapping Scope: #20 `x` ∩ `x`\nReason: a stranger's text";
        s.comments.push({ issue: 7, user: { login: "stranger", type: "User" }, body: forged });
      });
      for (const id of ["P1", "P2"]) {
        expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
      }
      scratch.gate("✔ evidence\n\ngate: GREEN\n", 0);
      const shipped = ticket("ship");
      expect(shipped.stderr).toContain("stub gh: unexpected call: pr create");
      const text = readFileSync(prBody, "utf8");
      expect(text).toContain(
        "Started while tickets with overlapping Scope were in flight (#20 `tools/ticket.mjs` ∩ `tools/**`): the owner wants both. If one of them merges first, this PR may need another ship.",
      );
      expect(text).not.toContain("a stranger's text");
    } finally {
      scratch.cleanup();
    }
  });

  it("records the sessions' usage before the evidence commit, which holds its line; a usage record without a session or failing warns and ship goes on", () => {
    const scratch = scratchRepo({ bundle: true });
    const { git, ticket } = scratch;
    const usageFile = ".aletha/evidence/7/usage.jsonl";
    const model = { model: "m", input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: null };
    const at = "2026-12-06T00:00:00.000Z";
    const line = JSON.stringify({ schema: 1, session: "s1", harness: "omp", at, models: [model] });
    const subject = () => git("log", "-1", "--format=%s").trim();
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.items = [{ number: 7, status: "Ready" }];
      });
      expect(ticket("start", "7").status).toBe(0);
      for (const id of ["P1", "P2"]) {
        expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
      }
      scratch.gate(RED, 1);

      // No session with --allow-none: exit 0, and its stderr line is still a warning.
      const none = `usage record: no session of ${scratch.repo} since ${at}`;
      scratch.usage({ stderr: `${none}\n`, code: 0 });
      const empty = ticket("ship");
      expect(empty.stdout).toContain(`ship: usage: ${none}\n`);
      expect(empty.stdout).toContain(`ship: running the gate\n${RED}`);
      expect(empty.stderr).toContain("ticket ship: gate is red\n");
      expect(subject()).toBe("chore(evidence): #7");
      const first = git("rev-parse", "HEAD").trim();
      expect(existsSync(join(scratch.repo, usageFile))).toBe(false);

      // A failing usage record (exit 1): its stderr line is a warning, and ship goes on.
      const failure = "usage record: /s.jsonl: token usage not recorded: EACCES";
      scratch.usage({ stderr: `${failure}\n`, code: 1 });
      const failed = ticket("ship");
      expect(failed.stdout).toContain(`ship: usage: ${failure}\n`);
      expect(failed.stdout).toContain(`ship: running the gate\n${RED}`);
      expect(git("rev-parse", "HEAD").trim()).toBe(first);

      // The recorded line alone makes a new evidence commit, and it is in that commit.
      scratch.usage({ file: usageFile, line, code: 0 });
      const recorded = ticket("ship");
      expect(recorded.stdout).not.toContain("ship: usage:");
      expect(recorded.stdout).toContain(`ship: running the gate\n${RED}`);
      expect(subject()).toBe("chore(evidence): #7");
      expect(git("rev-parse", "HEAD~1").trim()).toBe(first);
      expect(git("show", "--name-only", "--format=", "HEAD").trim()).toBe(usageFile);
      expect(git("show", `HEAD:${usageFile}`)).toBe(`${line}\n`);
      expect(git("status", "--porcelain")).toBe("");
      expect(scratch.usageCalls()).toEqual(Array(3).fill("usage record --allow-none"));
    } finally {
      scratch.cleanup();
    }
  });

  it("local checks read the last verdict line through the launcher; no verdict is red", () => {
    const scratch = scratchRepo({ bundle: true });
    const module = join(scratch.repo, "tools", "ticket", "commands", "ship-merge.mjs");
    const localChecks = (stdout, code) => {
      scratch.gate(stdout, code);
      const result = scratch.module(
        `const { localChecks } = await import(${JSON.stringify(pathToFileURL(module).href)});\nconsole.log(JSON.stringify(localChecks()));`,
      );
      expect(result.stderr).toBe("");
      const lines = result.stdout.trimEnd().split("\n");
      return { printed: lines.slice(0, -1).join("\n"), verdict: JSON.parse(lines.at(-1)) };
    };
    try {
      // The first `gate: RED` line names one id; the last, the verdict, names both.
      const nested = localChecks(NESTED, 1);
      expect(nested.verdict).toEqual({ green: false, failed: ["evidence", "review"] });
      expect(nested.printed).toBe(NESTED.trimEnd());
      expect(localChecks(RED, 1).verdict.failed).toEqual(["evidence", "review"]);
      const green = localChecks("✔ evidence\n✔ review\n\ngate: GREEN\n", 0);
      expect(green).toEqual({ printed: "", verdict: { green: true, failed: [] } });
      const silent = localChecks("✔ evidence\n", 0);
      expect(silent.verdict).toEqual({ green: false, failed: ["gate"] });
      expect(silent.printed).toContain('exited 0 without "gate: GREEN" as its last line');
      expect(scratch.gateCalls()).toEqual(
        Array(4).fill("gate run --budget 1200 --only evidence,proof-rules,review"),
      );
    } finally {
      scratch.cleanup();
    }
  });
});
