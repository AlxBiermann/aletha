import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SCENE_DAY, buildScene } from "../../../../fixtures/cockpit/scene.ts";
import { branchChangeKey } from "../evidence/index.ts";
import { metricsHistory } from "../testing/index.ts";
import { runQueue } from "./queue.ts";
import type { QueueOptions } from "./queue.ts";

const { ENV, git } = metricsHistory();
const PULLS = "https://github.com/acme/widgets/pull";
const SNAPSHOT = ".aletha/.cache/cockpit/open.json";

let dir = "";
let snapshot = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aletha-cockpit-"));
  buildScene({ dir, env: ENV, keyOf: (root) => branchChangeKey(root) });
  snapshot = readFileSync(join(dir, SNAPSHOT), "utf8");
});
beforeEach(() => {
  writeFileSync(join(dir, SNAPSHOT), snapshot);
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function queue(options: Partial<QueueOptions> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = runQueue(
    { format: "text", ...options },
    {
      cwd: dir,
      now: () => new Date(`${SCENE_DAY}T12:00:00Z`),
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
    },
  );
  return { code, lines, errors };
}

describe("aletha cockpit queue", () => {
  it("prints one line per waiting pull request, judged against the heads of the clone", () => {
    const { code, lines, errors } = queue();
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(lines).toEqual([
      "acme/widgets, fetched 2026-12-21T08:00:00Z: 7 of 9 open pull requests wait for a person",
      `#14 [holds up the main line: takes a change on main back] outside agentPaths: login.txt | missing: there is no evidence at this head (and 1 more) | ${PULLS}/14`,
      `#11 [ready] outside agentPaths: README.md | judge on evidence, 2 of 2 proofs passed | ${PULLS}/11`,
      `#13 [ready] protected: src/migrations/0002_orders.sql | missing: needs a look at the diff: src/migrations/0002_orders.sql | ${PULLS}/13`,
      `#16 [ready] outside agentPaths: notes.txt | judge on evidence, 1 of 1 proofs passed | ${PULLS}/16`,
      `#17 [ready] ticket #117 was written by someone without write access | missing: this clone lacks the head, so its evidence was not compared: git fetch origin main pull/17/head | ${PULLS}/17`,
      `#19 [ready] outside agentPaths: index.html | missing: there is no evidence at this head (and 1 more) | ${PULLS}/19`,
      `#12 [waits for its author] outside agentPaths: tools.txt | missing: P1 is stale: it ran on another change than this head's (and 2 more), 2 review threads unresolved | ${PULLS}/12`,
      "to compare every head with its evidence: git fetch origin main pull/17/head pull/18/head",
    ]);
  });

  it("gives the items as JSON with everything that is missing", () => {
    const { lines } = queue({ format: "json" });
    const { schema, on, items } = JSON.parse(lines.join("\n")) as {
      schema: number;
      on: string;
      items: { number: number; missing: string[] }[];
    };
    expect([schema, on]).toEqual([1, SCENE_DAY]);
    expect(items.find(({ number }) => number === 19)?.missing).toEqual([
      "there is no evidence at this head",
      expect.stringMatching(
        /^the evidence was not compared with the head: [0-9a-f]{10} shares no history with refs\/remotes\/origin\/main$/,
      ),
    ]);
    expect(items.find(({ number }) => number === 12)?.missing).toEqual([
      "P1 is stale: it ran on another change than this head's",
      "P2 has no proof",
      "red: aletha/guardrails (1 of 4 failed)",
    ]);
  });

  it("judges by the policy of the default branch, whatever the work tree holds", () => {
    const path = join(dir, ".aletha/policy.json");
    const own = readFileSync(path, "utf8");
    const expected = queue().lines;
    try {
      writeFileSync(path, own.replace(', "**/migrations/**"', "").replace('"src/**"', '"**"'));
      expect(queue().lines).toEqual(expected);
    } finally {
      writeFileSync(path, own);
    }
  });

  it("names the groups no row of the default branch's gate config is in", () => {
    const main = git(dir, ["rev-parse", "refs/remotes/origin/main"]);
    try {
      git(dir, ["checkout", "-q", "--detach", main]);
      git(dir, ["rm", "-q", ".aletha/gate.json"]);
      git(dir, ["commit", "-q", "-m", "no gate"]);
      git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
      const line = queue().lines.find((candidate) => candidate.startsWith("#13"));
      expect(line).toContain(
        "missing: aletha/guardrails judged nothing: no row of .aletha/gate.json",
      );
      expect(queue().lines.join()).not.toContain("judge on evidence");
    } finally {
      git(dir, ["update-ref", "refs/remotes/origin/main", main]);
      git(dir, ["checkout", "-q", "main"]);
    }
  });

  it("keeps a path with line breaks and terminal codes on its one line", () => {
    const text = snapshot.replace('"src/idea.txt"', '"infra/a\\n#1 [ready]\\u001b[2K"');
    writeFileSync(join(dir, SNAPSHOT), text);
    const line = queue().lines.find((candidate) => candidate.startsWith("#17"));
    expect(line).toContain("infra/a #1 [ready]\\u{1b}[2K");
    expect(queue().lines).toHaveLength(9);
  });

  it.each<[string, string, RegExp]>([
    ["no JSON", "{", /^cockpit queue: \.aletha\/\.cache\/cockpit\/open\.json is not JSON$/],
    ["an unknown key", '{ "schema": 1, "body": "x" }', /is not a valid snapshot:$/],
  ])("refuses a snapshot that is %s and names the fix", (_name, text, first) => {
    writeFileSync(join(dir, SNAPSHOT), text);
    const { code, errors, lines } = queue();
    expect(code).toBe(1);
    expect(lines).toEqual([]);
    expect(errors[0]).toMatch(first);
    expect(errors.at(-1)).toBe("fix: write it with `aletha cockpit fetch`");
  });

  it("refuses a missing snapshot, one of another repository and an impossible day", () => {
    expect(queue({ open: "none.json" }).errors[0]).toBe(
      "cockpit queue: cannot read none.json: no such file",
    );
    writeFileSync(join(dir, SNAPSHOT), snapshot.replaceAll("acme/widgets", "acme/other"));
    expect(queue().errors[0]).toBe(
      "cockpit queue: the snapshot is of acme/other, but the policy names acme/widgets",
    );
    expect(queue({ on: "2026-02-30" }).code).toBe(1);
  });
});
