import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { renderIdentitySection } from "../body.mjs";
import { finishMerged } from "../commands/ship-merge.mjs";
import { Refusal, useActor } from "../github.mjs";
import { identityLines } from "../identity.mjs";
import { readyQueue } from "../next-decision.mjs";
import { othersInProgress } from "../start-decision.mjs";
import { afterFailedClose } from "./github-labels.mjs";
import { trackerFor } from "./index.mjs";
import { exportRows, migrateLabels, planMigration, renderPlan, summaryLine } from "./migrate.mjs";
import { installStubGh, trackerPolicy, trackerWorld } from "./stub-gh.mjs";

const FIXTURE = resolve(import.meta.dirname, "../../fixtures/board-items.json");
const url = (n) => `https://github.com/example/app/issues/${n}`;
const WRITES = /^(api POST|api DELETE|issue close|label create)/;
const writes = (calls) => calls.filter((call) => WRITES.test(call));

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

let stub;
afterEach(() => stub?.restore());

describe("github-labels adapter", () => {
  let labels;
  let pauses;
  beforeEach(() => {
    stub = installStubGh(trackerWorld());
    labels = trackerFor(trackerPolicy("github-labels"));
    pauses = [];
    labels.sleep = (ms) => pauses.push(ms);
  });

  it("a status change adds the new label before it removes the others", () => {
    labels.ensureStatus(1, url(1), labels.option("Status", "In progress"));
    expect(writes(stub.calls())).toEqual([
      "api POST repos/example/app/issues/1/labels",
      "api DELETE repos/example/app/issues/1/labels/status%3Aready",
    ]);
    expect(stub.state().issues[1].labels).toEqual([
      "priority:p1",
      "size:s",
      "process",
      "status:in-progress",
    ]);
  });

  it("no status label reads as Backlog, a closed issue as Done whatever its labels", () => {
    expect(labels.item(3).status).toBe("Backlog");
    expect(labels.item(5).status).toBe("Done");
    expect(labels.items().map((item) => item.number)).toEqual([1, 2, 3, 4]);
  });

  it("two status labels refuse every read, naming the issue, after 4 reads over 9 s, until a write repairs them", () => {
    stub.edit((s) => s.issues[2].labels.push("status:in-review"));
    const listed = refusal(() => labels.items());
    expect(listed.message).toContain("#2: 2 status labels (status:in-progress, status:in-review)");
    expect(listed.message).toContain("seen on 4 reads over 9 s");
    expect(listed.next).toContain(
      "gh issue edit 2 -R example/app --remove-label <one of status:in-progress, status:in-review>",
    );
    expect(listed.next).toContain("ship and block finish their own ticket's change when run again");
    expect(stub.calls()).toEqual(Array(4).fill("issue list"));
    expect(pauses).toEqual([3000, 3000, 3000]);
    const viewed = refusal(() => labels.item(2));
    expect(viewed.message).toContain("#2: 2 status labels (status:in-progress, status:in-review)");
    expect(viewed.message).toContain("seen on 4 reads over 9 s");
    expect(stub.calls().slice(4)).toEqual(Array(4).fill("issue view"));
    expect(pauses).toEqual(Array(6).fill(3000));
    labels.ensureStatus(2, url(2), labels.option("Status", "In review"));
    expect(labels.item(2).status).toBe("In review");
    expect(stub.state().issues[2].labels).toEqual(["priority:p0", "size:m", "status:in-review"]);
  });

  it("a status change in flight is read again once and returns the new status (#314)", () => {
    // Another process's `set`: its POST landed, its DELETE lands after this process's first read.
    stub.edit((s) => {
      s.issues[1].labels.push("status:in-progress");
      s.labelGoes = { number: 1, label: "status:ready", after: 1 };
    });
    const listed = labels.items().find((item) => item.number === 1);
    expect(listed).toMatchObject({ status: "In progress", priority: "P1", size: "S" });
    expect(listed.ref.labels).not.toContain("status:ready");
    expect(stub.calls()).toEqual(["issue list", "issue list"]);
    expect(pauses).toEqual([3000]);
    stub.edit((s) => {
      s.issues[4].labels.push("status:in-progress");
      s.labelGoes = { number: 4, label: "status:ready", after: 1 };
    });
    const viewed = labels.item(4);
    expect(viewed.status).toBe("In progress");
    expect(viewed.ref.labels).toEqual(["priority:p0", "size:xs", "status:in-progress"]);
    expect(stub.calls().slice(2)).toEqual(["issue view", "issue view"]);
    expect(pauses).toEqual([3000, 3000]);
  });

  it("a status change in flight that clears on the last read passes; one more read is not made", () => {
    stub.edit((s) => {
      s.issues[4].labels.push("status:in-progress");
      s.labelGoes = { number: 4, label: "status:ready", after: 3 };
    });
    expect(labels.item(4).status).toBe("In progress");
    expect(stub.calls()).toEqual(Array(4).fill("issue view"));
    expect(pauses).toEqual([3000, 3000, 3000]);
  });

  it("three labels of a dimension, an unknown label, or a pair next to another problem: refuses without reading again", () => {
    const cases = [
      [["status:ready", "status:in-progress", "status:in-review"], "#4: 3 status labels"],
      [
        ["status:sideways", "priority:p0"],
        "#4: status:sideways is not a status of the label model",
      ],
      [["status:ready", "status:sideways"], "#4: 2 status labels (status:ready, status:sideways)"],
      [
        ["status:ready", "status:in-review", "size:xxl"],
        "#4: 2 status labels (status:ready, status:in-review); size:xxl is not a size of the label model",
      ],
    ];
    for (const [issueLabels, problem] of cases) {
      const before = stub.calls().length;
      stub.edit((s) => (s.issues[4].labels = issueLabels));
      const refused = refusal(() => labels.items());
      expect(refused.message).toContain(problem);
      expect(refused.message).not.toContain("seen on");
      expect(stub.calls().slice(before)).toEqual(["issue list"]);
    }
    expect(pauses).toEqual([]);
  });

  it("a pair on one issue next to an unknown label on another refuses without reading again", () => {
    stub.edit((s) => {
      s.issues[2].labels.push("status:in-review");
      s.issues[4].labels = ["priority:p9"];
    });
    const refused = refusal(() => labels.items());
    expect(refused.message).toContain("#2: 2 status labels");
    expect(refused.message).toContain("#4: priority:p9 is not a priority of the label model");
    expect(stub.calls()).toEqual(["issue list"]);
    expect(pauses).toEqual([]);
  });

  it("a refusal says seen on N reads only when every problem left is a pair", () => {
    const issue = (problems, pairs) => ({ number: 4, problems, involved: ["status:ready"], pairs });
    const pair = issue(["2 status labels (status:ready, status:in-review)"], 1);
    const three = issue(["3 status labels (status:ready, status:in-review, status:done)"], 0);
    expect(labels.broken([pair], 4).message).toContain(", seen on 4 reads over 9 s:");
    expect(labels.broken([pair], 1).message).not.toContain("seen on");
    expect(labels.broken([three], 2).message).not.toContain("seen on");
  });

  it("a label of a dimension the model does not know is refused, naming it", () => {
    stub.edit((s) => (s.issues[4].labels = ["priority:p9"]));
    expect(refusal(() => labels.items()).message).toContain(
      "#4: priority:p9 is not a priority of the label model",
    );
  });

  it("setting Done closes the issue and removes its status labels", () => {
    labels.ensureStatus(4, url(4), labels.option("Status", "Done"));
    expect(stub.state().issues[4]).toMatchObject({
      state: "CLOSED",
      labels: ["priority:p0", "size:xs"],
    });
    expect(writes(stub.calls())).toEqual([
      "issue close",
      "api DELETE repos/example/app/issues/4/labels/status%3Aready",
    ]);
  });

  it("creates a missing label once, never an existing one, and lists labels once", () => {
    labels.ensureStatus(1, url(1), labels.option("Status", "In review"));
    labels.ensureStatus(4, url(4), labels.option("Status", "In review"));
    labels.ensureStatus(4, url(4), labels.option("Status", "In progress"));
    const calls = stub.calls();
    expect(calls.filter((call) => call === "label list")).toHaveLength(1);
    expect(calls.filter((call) => call === "label create")).toHaveLength(1);
    expect(stub.state().labels).toContain("status:in-review");
  });

  it("refuses an unknown status, priority or size before any GitHub call", () => {
    for (const [field, name, valid] of [
      ["Status", "Sideways", "Backlog, Ready, In progress, In review, Done"],
      ["Priority", "P3", "P0, P1, P2"],
      ["Size", "XXL", "XS, S, M, L, XL"],
    ]) {
      expect(refusal(() => labels.option(field, name)).message).toBe(
        `unknown ${field} "${name}"; existing: ${valid}`,
      );
    }
    expect(stub.calls()).toEqual([]);
  });

  it("ranks P0 < P1 < P2 < unset", () => {
    const ranks = ["P0", "P1", "P2", null].map((p) => labels.rank("Priority", p));
    expect(ranks).toEqual([0, 1, 2, Number.MAX_SAFE_INTEGER]);
  });

  it("counts open issues with status:in-progress for the WIP limit, in one call", () => {
    stub.edit((s) => (s.issues[3].labels = ["status:in-progress"]));
    const others = othersInProgress(labels.items(), 7);
    expect(others.map((item) => item.number)).toEqual([2, 3]);
    expect(stub.calls()).toEqual(["issue list"]);
  });

  it("orders next over the issue list: Ready by priority, unset last, then number", () => {
    stub.edit((s) => {
      s.issues[2].labels = ["status:ready", "priority:p1"];
      s.issues[3].labels = ["status:ready"];
    });
    const ready = readyQueue(labels, labels.items());
    expect(ready).toEqual([
      { number: 4, priority: "P0" },
      { number: 1, priority: "P1" },
      { number: 2, priority: "P1" },
      { number: 3, priority: null },
    ]);
  });

  it("a failed removal other than a missing label refuses", () => {
    labels.removeLabel(1, "status:in-review");
    expect(refusal(() => labels.removeLabel(99, "status:ready")).message).toContain(
      "gh api repos/example/app/issues/99/labels/status%3Aready --method DELETE failed",
    );
  });
});

describe("Done after GitHub closed the issue itself (#268)", () => {
  const RACE = "GraphQL: Could not close the issue (closeIssue)";
  const CLOSE = "gh issue close 4 -R example/app --reason completed failed";
  const LINE = `#4 was closed by GitHub first (gh issue close: ${RACE}); it counts as Done, its status labels are removed`;
  let labels;
  /**
   * The world with #4 In review, and `issue close` failing with `error` (closing it if `closes`;
   * `viewError`: the issue cannot be read after the close).
   */
  function race(closes, error = RACE, viewError = undefined) {
    const world = trackerWorld();
    world.issues[4].labels = ["status:in-review", "priority:p0", "size:xs"];
    world.closeFails = { closes, error, viewError };
    stub = installStubGh(world);
    labels = trackerFor(trackerPolicy("github-labels"));
  }
  const done = () => labels.option("Status", "Done");

  it("GitHub closed it meanwhile: the failed close counts, the status labels go, one line says so", () => {
    race(true);
    expect(labels.ensureStatus(4, url(4), done())).toBe(LINE);
    expect(stub.state().issues[4]).toMatchObject({
      state: "CLOSED",
      labels: ["priority:p0", "size:xs"],
    });
    expect(stub.calls()).toEqual([
      "issue view",
      "issue close",
      "issue view",
      "api DELETE repos/example/app/issues/4/labels/status%3Ain-review",
    ]);
  });

  it("a failed close on an open issue refuses, naming the issue and gh's error", () => {
    race(false, "HTTP 403: Resource not accessible by integration");
    const error = refusal(() => labels.ensureStatus(4, url(4), done()));
    expect(error.message).toBe(
      `${CLOSE} and #4 is still open:\nHTTP 403: Resource not accessible by integration`,
    );
    expect(error.next).toBe(
      "check `gh auth status` and the message above, then run the command again (it completes the change)",
    );
    expect(stub.state().issues[4]).toMatchObject({
      state: "OPEN",
      labels: ["status:in-review", "priority:p0", "size:xs"],
    });
    expect(writes(stub.calls())).toEqual(["issue close"]);
  });

  it("a failed close on an issue that cannot be read again refuses, naming both failures", () => {
    race(false, RACE, "HTTP 502: Bad Gateway");
    const error = refusal(() => labels.ensureStatus(4, url(4), done()));
    expect(error.message).toBe(
      `${CLOSE} and #4 could not be read again (HTTP 502: Bad Gateway):\n${RACE}`,
    );
    expect(stub.calls()).toEqual(["issue view", "issue close", "issue view"]);
    expect(stub.state().issues[4].labels).toContain("status:in-review");
  });

  it("a refusal of the gh wrapper on the close (the App lacks the permission) passes unchanged", () => {
    race(false);
    const denied = new Refusal("gh issue close: the App lacks Issues: write", "grant it");
    useActor(() => ({
      ghEnv: () => ({ PATH: process.env.PATH }),
      ghDenied: (args) => (args[1] === "close" ? denied : null),
    }));
    try {
      expect(refusal(() => labels.ensureStatus(4, url(4), done()))).toBe(denied);
    } finally {
      useActor(() => null);
    }
    expect(stub.calls()).toEqual(["issue view", "issue close"]);
  });

  it("a closed issue is not closed again: its status labels are removed, no line", () => {
    race(true);
    stub.edit((s) => (s.issues[4].state = "CLOSED"));
    expect(labels.ensureStatus(4, url(4), done())).toBeNull();
    expect(stub.state().issues[4].labels).toEqual(["priority:p0", "size:xs"]);
    expect(stub.calls()).toEqual([
      "issue view",
      "api DELETE repos/example/app/issues/4/labels/status%3Ain-review",
    ]);
  });

  it("decides a failed close by the second read: closed, still open, or unread", () => {
    const failed = { command: "gh issue close 4", error: RACE, out: `${RACE}\n` };
    expect(afterFailedClose(4, failed, { state: "CLOSED" })).toBe(
      `#4 was closed by GitHub first (gh issue close: ${RACE}); it counts as Done, its status labels are removed`,
    );
    expect(refusal(() => afterFailedClose(4, failed, { state: "OPEN" })).message).toBe(
      `gh issue close 4 failed and #4 is still open:\n${RACE}`,
    );
    const unread = { error: "HTTP 502: Bad Gateway" };
    expect(refusal(() => afterFailedClose(4, failed, unread)).message).toBe(
      `gh issue close 4 failed and #4 could not be read again (HTTP 502: Bad Gateway):\n${RACE}`,
    );
  });

  it("the finish path after a lost close race prints the line and merged:, then removes the worktree", () => {
    race(true);
    const base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-finish-")));
    const env = { PATH: process.env.PATH, HOME: base, GIT_CONFIG_GLOBAL: "/dev/null" };
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_COMMITTER_NAME: "p" });
    Object.assign(env, { GIT_AUTHOR_EMAIL: "p@x.invalid", GIT_COMMITTER_EMAIL: "p@x.invalid" });
    const gitIn = (args, cwd) => {
      const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
      return {
        code: result.status,
        stdout: result.stdout,
        out: `${result.stdout}${result.stderr}`,
      };
    };
    try {
      const repo = join(base, "repo");
      const dir = join(base, "repo-worktrees", "4");
      const branch = "agent/4-four";
      mkdirSync(repo);
      initScratchGit({ cwd: repo, env, quiet: true, branch: "main" });
      gitIn(["commit", "-q", "--allow-empty", "-m", "main"], repo);
      gitIn(["worktree", "add", "-q", "-b", branch, dir], repo);
      const lines = [];
      const unexpected = () => {
        throw new Error("no git call in the checkout of a linked worktree");
      };
      const ops = { linked: () => true, gitOk: unexpected, git: unexpected, gitIn };
      Object.assign(ops, { place: () => ({ main: repo, dir }), say: (l) => lines.push(l) });
      const prUrl = "https://github.com/example/app/pull/40";
      finishMerged({ board: labels, n: 4, issueUrl: url(4), branch, prUrl, done: done() }, ops);
      expect(lines.slice(0, 3)).toEqual([
        LINE,
        `merged: ${prUrl}`,
        `worktree removed: ${dir} (branch ${branch} deleted)`,
      ]);
      expect(existsSync(dir)).toBe(false);
      expect(stub.state().issues[4]).toMatchObject({
        state: "CLOSED",
        labels: ["priority:p0", "size:xs"],
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("the App's tracker lines", () => {
  const app = { kind: "app", login: "bot[bot]", appId: 5, id: 6, email: "6+bot[bot]@x" };
  const inputs = { hits: [], autoMerge: { enabled: false }, codeOwner: "owner" };

  it("name the App for labels and the ambient login for the Project", () => {
    expect(identityLines("start", { ...app, tracker: "github-labels" })[1]).toBe(
      "start: the tracker (issue labels) is read and written as bot[bot]",
    );
    expect(identityLines("start", { ...app, tracker: "github-project" })[1]).toContain(
      "the project board is read and written with the ambient gh login",
    );
    const labelled = renderIdentitySection({
      ...inputs,
      facts: { ...app, tracker: "github-labels" },
    });
    expect(labelled).toContain("- Tracker: issue labels, read and written by `bot[bot]`.\n");
    const project = renderIdentitySection({
      ...inputs,
      facts: { ...app, tracker: "github-project" },
    });
    expect(project).toContain("- Project board: updated with the ambient `gh` login");
  });
});

const ALETHA = { board: { owner: "AlxBiermann", number: 1, repo: "AlxBiermann/aletha" } };
const FIELDS = trackerWorld().fields;

describe("migrate-labels", () => {
  it("plans the export: one line per issue, skips Done and another repository", () => {
    const { rows, otherRepo } = exportRows(
      JSON.parse(readFileSync(FIXTURE, "utf8")),
      "AlxBiermann/aletha",
    );
    const plan = planMigration(rows, FIELDS);
    expect([...renderPlan(plan, otherRepo), summaryLine(plan, false)]).toEqual([
      "#101: status Backlog → status:backlog; priority P2 → priority:p2",
      "#102: status Ready → status:ready; priority P1 → priority:p1; size S → size:s; remove status:backlog",
      "#103: status In progress → status:in-progress; priority P0 → priority:p0; size M → size:m",
      "#104: status In review → status:in-review; priority P1 → priority:p1; size XS → size:xs",
      "#106: status (none) → status:backlog",
      "up to date: 1",
      "skipped: 1 closed or Done, 1 in another repository",
      "unmappable: 1",
      '  #109: Priority "P3" is not in the label model (P0, P1, P2)',
      "dry run: 5 issues, nothing written",
    ]);
  });

  it("an open issue that is Done on the board is unmappable", () => {
    const row = { number: 7, state: "OPEN", status: "Done", priority: null, size: null };
    const plan = planMigration([{ ...row, labels: [] }], FIELDS);
    expect(plan.unmappable).toEqual([
      {
        number: 7,
        reason:
          "open on GitHub but Done on the board; close it or give it another status on the board",
      },
    ]);
  });

  it("a dry run from an export makes no GitHub call", () => {
    stub = installStubGh(trackerWorld());
    const lines = [];
    migrateLabels({ policy: ALETHA, from: FIXTURE, apply: false, say: (l) => lines.push(l) });
    expect(lines.at(-1)).toBe("dry run: 5 issues, nothing written");
    expect(stub.calls()).toEqual([]);
  });

  it("--apply writes the planned labels, and a second run writes nothing", () => {
    const world = { ...trackerWorld(), repo: "AlxBiermann/aletha", labels: [] };
    world.issues = {};
    for (const n of [101, 102, 103, 104, 105, 106, 107, 109, 120]) {
      world.issues[n] = { number: n, title: `#${n}`, state: "OPEN", labels: [], url: `u/${n}` };
    }
    world.issues[102].labels = ["status:backlog", "gates"];
    world.issues[107].labels = ["status:ready", "priority:p0", "size:xs"];
    stub = installStubGh(world);
    const run = () => {
      const lines = [];
      const error = refusal(() =>
        migrateLabels({ policy: ALETHA, from: FIXTURE, apply: true, say: (l) => lines.push(l) }),
      );
      return { lines, error };
    };
    const first = run();
    expect(first.error.message).toBe("2 issue(s) could not be mapped (listed above)");
    expect(first.lines).toContain(
      "  #105: open on GitHub but Done on the board; close it or give it another status on the board",
    );
    expect(first.lines).toContain("not on the board (read as Backlog): #120");
    expect(first.lines.at(-1)).toBe("applied: 5 issues");
    const issues = stub.state().issues;
    expect(issues[102].labels.sort()).toEqual(["gates", "priority:p1", "size:s", "status:ready"]);
    expect(issues[106].labels).toEqual(["status:backlog"]);
    expect(issues[105].labels).toEqual([]);
    const written = writes(stub.calls()).length;
    const second = run();
    expect(second.lines.at(-1)).toBe("applied: 0 issues");
    expect(writes(stub.calls())).toHaveLength(written);
  });

  it("a live dry run reads the Project and the labels, and lists open issues not on the board", () => {
    const world = trackerWorld();
    world.issues[3].labels = ["status:ready"];
    world.issues[6] = { ...world.issues[3], number: 6, title: "six", labels: [] };
    stub = installStubGh(world);
    const lines = [];
    const policy = trackerPolicy("github-labels");
    migrateLabels({ policy, from: undefined, apply: false, say: (l) => lines.push(l) });
    expect(lines).toEqual([
      "#3: status Backlog → status:backlog; remove status:ready",
      "up to date: 3",
      "skipped: 1 closed or Done, 1 in another repository",
      "unmappable: 0",
      "not on the board (read as Backlog): #6",
      "dry run: 1 issues, nothing written",
    ]);
    expect(writes(stub.calls())).toEqual([]);
  });

  it("refuses input that is not a board export, or holds no issue of the repository", () => {
    expect(refusal(() => exportRows({}, "AlxBiermann/aletha")).message).toBe(
      "the board export has no items list",
    );
    const dir = mkdtempSync(join(tmpdir(), "aletha-export-"));
    try {
      const other = join(dir, "other.json");
      writeFileSync(other, JSON.stringify({ items: [] }));
      const say = () => undefined;
      const error = refusal(() =>
        migrateLabels({ policy: ALETHA, from: other, apply: false, say }),
      );
      expect(error.message).toBe(`the board export ${other} holds no issue of AlxBiermann/aletha`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
