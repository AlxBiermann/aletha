import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Refusal } from "../github.mjs";
import { readyQueue } from "../next-decision.mjs";
import { othersInProgress } from "../start-decision.mjs";
import { trackerFor } from "./index.mjs";
import { installStubGh, trackerPolicy, trackerWorld } from "./stub-gh.mjs";

// One interface, two adapters (#127): every scenario runs against `github-labels` and
// `github-project` on the same stubbed GitHub world (`stub-gh.mjs`), so they answer alike.
const url = (n) => `https://github.com/example/app/issues/${n}`;
const WRITES = /^(project item-edit|project item-add|api POST|api DELETE|issue close|label create)/;
const writes = (calls) => calls.filter((call) => WRITES.test(call));
const withoutRef = (item) => Object.fromEntries(Object.entries(item).filter(([k]) => k !== "ref"));

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** What only one adapter says differently: an open issue the Project does not hold. */
const UNTRACKED = { "github-labels": "Backlog", "github-project": null };

describe.each(["github-labels", "github-project"])("adapter %s", (adapter) => {
  let stub;
  let tracker;
  beforeEach(() => {
    stub = installStubGh(trackerWorld());
    tracker = trackerFor(trackerPolicy(adapter));
  });
  afterEach(() => stub.restore());

  it("names its fields' values in board order", () => {
    expect(tracker.name).toBe(adapter);
    expect(tracker.fields()).toEqual(trackerWorld().fields);
  });

  it("lists the open issues with status, priority and size, in one call", () => {
    const open = tracker
      .items()
      .filter((item) => item.state === "OPEN")
      .map(withoutRef)
      .sort((a, b) => a.number - b.number);
    expect(open).toEqual([
      { number: 1, title: "one", state: "OPEN", status: "Ready", priority: "P1", size: "S" },
      { number: 2, title: "two", state: "OPEN", status: "In progress", priority: "P0", size: "M" },
      { number: 3, title: "three", state: "OPEN", status: "Backlog", priority: null, size: null },
      { number: 4, title: "four", state: "OPEN", status: "Ready", priority: "P0", size: "XS" },
    ]);
    expect(stub.calls()).toHaveLength(1);
  });

  it("reads one issue's status; a closed issue is Done", () => {
    expect(tracker.item(1).status).toBe("Ready");
    expect(tracker.item(5).status).toBe("Done");
  });

  it("an open issue the tracker never saw: Backlog for labels, untracked for the Project", () => {
    stub.edit((s) => (s.issues[6] = { ...s.issues[3], number: 6, title: "six" }));
    expect(tracker.item(6)?.status ?? null).toBe(UNTRACKED[adapter]);
  });

  it("sets a status, and ensureStatus writes only when it differs", () => {
    tracker.ensureStatus(1, url(1), tracker.option("Status", "In review"));
    expect(tracker.item(1).status).toBe("In review");
    const before = writes(stub.calls()).length;
    expect(before).toBeGreaterThan(0);
    tracker.ensureStatus(1, url(1), tracker.option("Status", "In review"));
    expect(writes(stub.calls())).toHaveLength(before);
  });

  it("sets a status through the ref items() returns", () => {
    const four = tracker.items().find((item) => item.number === 4);
    tracker.set(four.ref, tracker.option("Status", "In progress"));
    expect(tracker.item(4).status).toBe("In progress");
  });

  it("sets Done", () => {
    tracker.ensureStatus(4, url(4), tracker.option("Status", "Done"));
    expect(tracker.item(4).status).toBe("Done");
  });

  it("adds a new issue with its fields, status last", () => {
    stub.edit((s) => (s.issues[7] = { ...s.issues[3], number: 7, title: "seven", url: url(7) }));
    const ref = tracker.add({ number: 7, url: url(7) });
    tracker.set(ref, tracker.option("Priority", "P2"));
    tracker.set(ref, tracker.option("Size", "L"));
    tracker.set(ref, tracker.option("Status", "Ready"));
    tracker.ensureStatus(7, url(7), tracker.option("Status", "Ready"));
    const seven = tracker.items().find((item) => item.number === 7);
    expect(withoutRef(seven)).toEqual({
      number: 7,
      title: "seven",
      state: "OPEN",
      status: "Ready",
      priority: "P2",
      size: "L",
    });
  });

  it("orders Ready issues for next by priority, unset last, then number", () => {
    stub.edit((s) => {
      s.issues[3].labels = ["status:ready"];
      s.items[2].status = "Ready";
    });
    const ready = readyQueue(tracker, tracker.items()).map((item) => item.number);
    expect(ready).toEqual([4, 1, 3]);
    expect(tracker.rank("Priority", "P0")).toBeLessThan(tracker.rank("Priority", "P2"));
    expect(tracker.rank("Priority", null)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("counts work in progress for the WIP limit, the started issue excluded", () => {
    stub.edit((s) => {
      s.issues[3].labels = ["status:in-progress"];
      s.items[2].status = "In progress";
    });
    const items = tracker.items();
    expect(othersInProgress(items, 9).map((item) => item.number)).toEqual([2, 3]);
    expect(othersInProgress(items, 2).map((item) => item.number)).toEqual([3]);
  });

  it("refuses an unknown status or priority with the valid names", () => {
    expect(refusal(() => tracker.option("Status", "Sideways")).message).toBe(
      'unknown Status "Sideways"; existing: Backlog, Ready, In progress, In review, Done',
    );
    expect(refusal(() => tracker.option("Priority", "P9")).message).toBe(
      'unknown Priority "P9"; existing: P0, P1, P2',
    );
  });

  it("names the command that adds an issue by hand", () => {
    expect(tracker.addCommand({ number: 7, url: url(7) })).toContain("7");
  });
});
