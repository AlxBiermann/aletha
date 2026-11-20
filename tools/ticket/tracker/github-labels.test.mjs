import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { othersInProgress, readyQueue } from "../../ticket.mjs";
import { renderIdentitySection } from "../body.mjs";
import { Refusal } from "../github.mjs";
import { identityLines } from "../identity.mjs";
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
  beforeEach(() => {
    stub = installStubGh(trackerWorld());
    labels = trackerFor(trackerPolicy("github-labels"));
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

  it("two status labels refuse every read, naming the issue, until a write repairs them", () => {
    stub.edit((s) => s.issues[2].labels.push("status:in-review"));
    const listed = refusal(() => labels.items());
    expect(listed.message).toContain("#2: 2 status labels (status:in-progress, status:in-review)");
    expect(listed.next).toContain(
      "gh issue edit 2 -R example/app --remove-label <one of status:in-progress, status:in-review>",
    );
    expect(listed.next).toContain("ship and block finish their own ticket's change when run again");
    expect(refusal(() => labels.item(2)).message).toContain("#2: 2 status labels");
    labels.ensureStatus(2, url(2), labels.option("Status", "In review"));
    expect(labels.item(2).status).toBe("In review");
    expect(stub.state().issues[2].labels).toEqual(["priority:p0", "size:m", "status:in-review"]);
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

const TRELLIS = { board: { owner: "AlxBiermann", number: 1, repo: "AlxBiermann/trellis" } };
const FIELDS = trackerWorld().fields;

describe("migrate-labels", () => {
  it("plans the export: one line per issue, skips Done and another repository", () => {
    const { rows, otherRepo } = exportRows(
      JSON.parse(readFileSync(FIXTURE, "utf8")),
      "AlxBiermann/trellis",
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
    migrateLabels({ policy: TRELLIS, from: FIXTURE, apply: false, say: (l) => lines.push(l) });
    expect(lines.at(-1)).toBe("dry run: 5 issues, nothing written");
    expect(stub.calls()).toEqual([]);
  });

  it("--apply writes the planned labels, and a second run writes nothing", () => {
    const world = { ...trackerWorld(), repo: "AlxBiermann/trellis", labels: [] };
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
        migrateLabels({ policy: TRELLIS, from: FIXTURE, apply: true, say: (l) => lines.push(l) }),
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
    expect(refusal(() => exportRows({}, "AlxBiermann/trellis")).message).toBe(
      "the board export has no items list",
    );
    const dir = mkdtempSync(join(tmpdir(), "trellis-export-"));
    try {
      const other = join(dir, "other.json");
      writeFileSync(other, JSON.stringify({ items: [] }));
      const say = () => undefined;
      const error = refusal(() =>
        migrateLabels({ policy: TRELLIS, from: other, apply: false, say }),
      );
      expect(error.message).toBe(`the board export ${other} holds no issue of AlxBiermann/trellis`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
