import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drawSample } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { metricsHistory } from "../testing/index.ts";
import { runRecord, runSample, sampleView } from "./sample.ts";
import type { RecordOptions, SampleOptions } from "./sample.ts";

const { cleanup, commit, tempRepo } = metricsHistory();
afterEach(cleanup);

const DAY = "2026-12-21";
const SAMPLES = ".aletha/samples.jsonl";
const DEFAULTS = { size: "3", window: "7", ref: "main" };

/** Merged on the days 12 to 20 as #12 to #20; #15 was approved, and nobody knows about #16. */
function history(since = "2026-12-01") {
  const dir = tempRepo();
  commit(dir, "start", "2026-12-01T10:00:00Z", { "a.txt": "a" });
  const commits = new Map<number, string>();
  for (let n = 12; n <= 20; n += 1) {
    const sha = commit(dir, `change (#${String(n)})`, `2026-12-${String(n)}T10:00:00Z`, {
      [`${String(n)}.txt`]: "x",
    });
    commits.set(n, sha);
  }
  const pulls = [...commits].map(([number, mergeCommit]) => ({
    number,
    headRefName: `agent/${String(number)}-x`,
    headSha: "a".repeat(40),
    createdAt: "2026-12-11T10:00:00Z",
    mergedAt: `2026-12-${String(number)}T10:00:00Z`,
    mergeCommit,
    firstCommitAt: null,
    ...(number === 16
      ? {}
      : {
          review: {
            mergedBy: "bot",
            approvals:
              number === 15
                ? [
                    {
                      state: "APPROVED",
                      submittedAt: "2026-12-14T10:00:00Z",
                      kind: "diff",
                      mayWrite: true,
                      onMergedHead: true,
                    },
                  ]
                : [],
          },
        }),
  }));
  const snapshot = { schema: 1, repo: "acme/widgets", since, fetchedAt: `${DAY}T08:00:00Z` };
  mkdirSync(join(dir, ".aletha/.cache/metrics"), { recursive: true });
  writeFileSync(
    join(dir, ".aletha/.cache/metrics/github.json"),
    JSON.stringify({ ...snapshot, pulls, runs: [] }),
  );
  return { dir, sha: (n: number) => commits.get(n) ?? "" };
}

function context(dir: string, today: string) {
  const lines: string[] = [];
  const errors: string[] = [];
  const now = () => new Date(`${today}T12:00:00Z`);
  const io = {
    cwd: dir,
    now,
    log: (line: string) => lines.push(line),
    error: (line: string) => errors.push(line),
  };
  return { lines, errors, io };
}

function sample(dir: string, options: Partial<SampleOptions> = {}, today = DAY) {
  const { lines, errors, io } = context(dir, today);
  return { code: runSample({ ...DEFAULTS, ...options }, io), lines, errors };
}

function record(dir: string, commitName: string, options: Partial<RecordOptions>, today = DAY) {
  const { lines, errors, io } = context(dir, today);
  const code = runRecord(commitName, { ...DEFAULTS, outcome: "ok", ...options }, io);
  return { code, lines, errors };
}

/** The commits a sample's lines name. */
const drawn = (lines: readonly string[]) =>
  lines.flatMap((line) => /^[0-9a-f]{40}/.exec(line) ?? []);

describe("aletha cockpit sample", () => {
  it("prints the same draw all day, without the approved change and naming the unknown one", () => {
    const { dir, sha } = history();
    const { code, lines } = sample(dir, { size: "20" });
    expect(code).toBe(0);
    expect(lines[0]).toBe(
      "sample of 2026-12-21: 5 of 5 changes merged 2026-12-14 to 2026-12-20 without an approval that counts",
    );
    expect([...drawn(lines)].sort()).toEqual([14, 17, 18, 19, 20].map(sha).sort());
    expect(lines.join("\n")).toContain(
      "1 left out: the snapshot does not say whether their approvals count",
    );
    const three = sample(dir);
    expect(drawn(three.lines)).toEqual(drawn(lines).slice(0, 3));
    commit(dir, "today (#21)", "2026-12-21T10:00:00Z", { "21.txt": "x" });
    expect(sample(dir).lines).toEqual(three.lines);
    expect(existsSync(join(dir, SAMPLES))).toBe(false);
  });

  it("records an outcome once, keeps the day's list and does not draw the change again", () => {
    const { dir } = history();
    const [first = ""] = drawn(sample(dir).lines);
    expect(record(dir, first.slice(0, 10), {}).lines).toEqual([
      expect.stringMatching(new RegExp(`^recorded ok for ${first} \\(#\\d+\\): ${SAMPLES}$`)),
    ]);
    expect(JSON.parse(readFileSync(join(dir, SAMPLES), "utf8"))).toEqual({
      schema: 1,
      commit: first,
      drawn: DAY,
      reviewed: DAY,
      outcome: "ok",
    });
    expect(sample(dir).lines[1]).toContain(`${first} `);
    expect(sample(dir).lines[1]).toContain("reviewed 2026-12-21: ok");
    const again = record(dir, first, { outcome: "finding", note: "it broke" });
    expect(again.code).toBe(1);
    expect(again.errors).toEqual([
      `cockpit sample: ${first} was reviewed on 2026-12-21: ok; nothing written`,
    ]);
    const tomorrow = sample(dir, { size: "20", on: "2026-12-22" }, "2026-12-22");
    expect(tomorrow.errors[0]).toContain("the snapshot ends 2026-12-21");
    const text = readFileSync(join(dir, ".aletha/.cache/metrics/github.json"), "utf8");
    writeFileSync(
      join(dir, ".aletha/.cache/metrics/github.json"),
      text.replace(`${DAY}T08`, "2026-12-22T08"),
    );
    const next = drawn(sample(dir, { size: "20" }, "2026-12-22").lines);
    expect(next.length).toBeGreaterThan(0);
    expect(next).not.toContain(first);
  });

  it("prints how to queue a finding, with the commit as its source and the note quoted", () => {
    const { dir } = history();
    const [first = ""] = drawn(sample(dir).lines);
    const { lines } = record(dir, first, { outcome: "finding", note: "it's $(broken)" });
    expect(lines.at(-1)).toBe(
      `aletha correct add --class unclassified --source 'https://github.com/acme/widgets/commit/${first}' --note 'it'\\''s $(broken)'`,
    );
    expect(sample(dir, { status: true }).lines).toEqual([
      "samples: 3 drawn, 1 reviewed, 2 open; 1 of 1 with a finding (1.0000)",
    ]);
  });

  it("gives the queue page the options its record line needs", () => {
    const { dir } = history();
    const github = "my snapshot.json";
    copyFileSync(join(dir, ".aletha/.cache/metrics/github.json"), join(dir, github));
    expect(sampleView(DAY, github, dir, "main")).toMatchObject({
      options: " --github 'my snapshot.json'",
    });
    expect(sampleView(DAY, undefined, dir, "main")).toMatchObject({ options: "" });
  });

  it("refuses an unknown commit, one out of the draw and a finding without a note", () => {
    const { dir, sha } = history();
    for (const name of ["f".repeat(40), sha(15), sha(12), "main", "-x"]) {
      const { code, errors } = record(dir, name, {});
      expect(code).toBe(1);
      expect(errors[0]).toBe(
        `cockpit sample: "${name}" is not in the sample of 2026-12-21; nothing written`,
      );
    }
    const [first = ""] = drawn(sample(dir).lines);
    for (const note of [undefined, "  ", "two\nlines"]) {
      const { errors } = record(dir, first, {
        outcome: "finding",
        ...(note === undefined ? {} : { note }),
      });
      expect(errors[0]).toContain("a finding needs --note");
    }
    expect(existsSync(join(dir, SAMPLES))).toBe(false);
  });

  it("refuses a snapshot that starts too late, a broken record file and a size of 0", () => {
    const late = history("2026-12-18");
    expect(sample(late.dir).errors).toEqual([
      "cockpit sample: the draw of 2026-12-21 needs the approvals of 2026-12-14 to 2026-12-20, and the snapshot starts 2026-12-18",
      "fix: aletha metrics fetch --since 2026-12-14",
    ]);
    const { dir } = history();
    expect(sample(dir, { size: "0" }).errors[0]).toContain("--size must be a whole number");
    writeFileSync(join(dir, SAMPLES), "{}\n");
    expect(sample(dir).errors[0]).toContain(`${SAMPLES} is invalid; nothing drawn or written:`);
  });
});

describe("the chance of a change", () => {
  it("is about the same for each of twenty changes over ten thousand draws", () => {
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    const changes = Array.from({ length: 20 }, (_, i) => ({
      commit: sha256(`change ${String(i)}`).slice(0, 40),
      mergedAt: "1999-12-31T10:00:00Z",
    }));
    const first = new Map(changes.map((change) => [change, 0]));
    for (let day = 0; day < 10_000; day += 1) {
      const on = new Date(Date.UTC(2000, 0, 1 + day)).toISOString().slice(0, 10);
      const draw = drawSample({
        changes,
        approved: () => false,
        samples: [],
        on,
        window: 20_000,
        sha256,
      });
      const [taken] = draw.order;
      if (taken !== undefined) first.set(taken, (first.get(taken) ?? 0) + 1);
    }
    // 500 expected each, with a standard deviation of about 22: five of them either way.
    for (const count of first.values()) {
      expect(count).toBeGreaterThan(390);
      expect(count).toBeLessThan(610);
    }
  });
});
