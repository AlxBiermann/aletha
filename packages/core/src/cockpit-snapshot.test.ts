import { describe, expect, it } from "vitest";
import {
  OPEN_TEXT_MAX,
  OpenSnapshotError,
  cappedLine,
  parseOpenSnapshot,
  serializeOpenSnapshot,
} from "./cockpit-snapshot.ts";
import type { OpenSnapshot } from "./cockpit-snapshot.ts";

const pull = (number: number, extra: object = {}) => ({
  number,
  title: "A change",
  headSha: "a".repeat(40),
  headBranch: "agent/1-a",
  base: "main",
  draft: false,
  createdAt: "2026-12-18T09:00:00Z",
  author: "bot",
  files: ["src/a.ts"],
  renamed: [],
  checks: [],
  reviews: [],
  unresolvedThreads: 0,
  autoMerge: false,
  evidencePage: null,
  ticket: null,
  evidence: { state: "none" },
  ...extra,
});

const snapshot = (pulls: readonly object[], extra: object = {}) =>
  ({
    schema: 1,
    repo: "acme/widgets",
    url: "https://github.com/acme/widgets",
    defaultBranch: "main",
    fetchedAt: "2026-12-21T08:00:00Z",
    required: [],
    pulls,
    ...extra,
  }) as unknown as OpenSnapshot;

function issuesOf(input: unknown): readonly string[] {
  try {
    parseOpenSnapshot(input);
    return [];
  } catch (error) {
    if (!(error instanceof OpenSnapshotError)) throw error;
    return error.issues;
  }
}

describe("the snapshot of the open pull requests", () => {
  it("reads back what it writes, sorted by number", () => {
    const text = serializeOpenSnapshot(snapshot([pull(9), pull(3)]));
    expect(parseOpenSnapshot(JSON.parse(text)).pulls.map(({ number }) => number)).toEqual([3, 9]);
    expect(serializeOpenSnapshot(JSON.parse(text) as OpenSnapshot)).toBe(text);
  });

  it("refuses text nobody may keep, naming its key", () => {
    expect(issuesOf(snapshot([pull(1, { body: "x", login: "ada" })]))).toEqual([
      "pulls.0.body: unknown key",
      "pulls.0.login: unknown key",
    ]);
  });

  it.each([
    ["a title with an escape sequence", { title: "a\u001b[31mb" }, "pulls.0.title"],
    ["a title that turns the reading direction", { title: "a\u202Eb" }, "pulls.0.title"],
    ["a title above the cap", { title: "x".repeat(OPEN_TEXT_MAX + 1) }, "pulls.0.title"],
    ["a script link", { evidencePage: "javascript:alert(1)" }, "pulls.0.evidencePage"],
  ])("refuses %s", (_name, extra, key) => {
    expect(issuesOf(snapshot([pull(1, extra)])).every((issue) => issue.startsWith(key))).toBe(true);
    expect(issuesOf(snapshot([pull(1, extra)])).length).toBeGreaterThan(0);
  });

  it("refuses the page of another repository, on which every link would point", () => {
    expect(issuesOf(snapshot([], { url: "https://github.com/evil/widgets" }))).toEqual([
      "url: must be the page of `repo`",
    ]);
    expect(issuesOf(snapshot([], { url: "http://github.com/acme/widgets" }))).toHaveLength(1);
  });
});

describe("a capped line", () => {
  it("never ends in half of a character and stays as it is the second time", () => {
    const long = cappedLine(`${"x".repeat(OPEN_TEXT_MAX - 2)}\u{1F600}yy`);
    expect(long).toBe(`${"x".repeat(OPEN_TEXT_MAX - 2)}…`);
    expect(cappedLine(long)).toBe(long);
  });
});
