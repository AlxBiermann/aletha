import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { GATE_GROUPS, parseGateConfig } from "@aletha/core";
import type { GateGroup } from "@aletha/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGate } from "../gate/index.ts";
import { consumerFixture } from "../testing/index.ts";
import { runInit } from "./setup/run.ts";
import { runUpdate } from "./update/run.ts";

const { BIN, CORRECTIONS, ENV, GATE, MAP, TICKET_BRANCH } = consumerFixture;
const { capture, checkouts, commit, consumerRepo, edit, git, headOf } = consumerFixture;
const LEVEL = resolve(import.meta.dirname, "../../../../fixtures/level/repo");
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-published-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** Every test here runs the static gate, whose rows are child processes. */
const SPAWNS = { timeout: 120_000 };
const ALL_GREEN = { guardrails: "success", evidence: "success", "feature-map": "success" };
const ALL_RED = { guardrails: "failure", evidence: "failure", "feature-map": "failure" };

interface CheckRun {
  readonly name: string;
  readonly conclusion: string;
  readonly output: { readonly title: string; readonly summary: string };
}

let set = "";
/** The repository with a change on its ticket branch, whose rows are all green. */
let green = "";
beforeAll(() => {
  set = consumerRepo(join(SCRATCH, "set-up"), LEVEL);
  green = repo();
  change(green);
  capture(green);
}, 120_000);

/** A copy of the repository `init` set up, on its ticket branch. */
function repo(): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  git(SCRATCH, "clone", "-q", "--branch", "main", set, dir);
  git(dir, "switch", "-q", "-c", TICKET_BRANCH);
  return dir;
}

/** Commits a change of the app on the ticket branch, with what `also` does to the tree. */
function change(dir: string, also: (dir: string) => void = () => undefined): void {
  edit(dir, "src/main.rs", (text) => `${text}\n`);
  also(dir);
  commit(dir, "feat: count");
}

/** A stub of the check runs API on a loopback port: its base URL and the bodies it was sent. */
const received: CheckRun[] = [];
const api = createServer((request, response) => {
  void text(request).then((body) => {
    received.push(JSON.parse(body) as CheckRun);
    response.writeHead(201, { "content-type": "application/json" }).end('{"id":7}');
  });
});
beforeAll(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
});
afterAll(() => {
  api.close();
});

/** `aletha gate publish` of `results` for `sha` against the stub: the exit code and what it posted. */
async function publish(results: string, sha: string) {
  received.length = 0;
  const address = api.address();
  if (address === null || typeof address === "string") throw new Error("the stub has no port");
  const url = `http://127.0.0.1:${String(address.port)}`;
  const child = spawn(
    process.execPath,
    [BIN, "gate", "publish", "--results", results, "--sha", sha, "--api-url", url],
    { env: { ...ENV, GITHUB_TOKEN: "test-token", GITHUB_REPOSITORY: "acme/x" } },
  );
  const [output] = await Promise.all([text(child.stderr), once(child, "close")]);
  return { code: child.exitCode, output, posted: [...received] };
}

/**
 * The static gate of the default branch's config (after `adjust`) over the head of `dir`, as the
 * job `judge` runs it, then `gate publish` on its results file: the path of that file and the runs
 * posted.
 */
async function published(dir: string, adjust?: (config: string) => string) {
  const { base, pr } = checkouts(dir, mkdtempSync(join(SCRATCH, "judge-")));
  git(pr, "switch", "-q", "-C", TICKET_BRANCH);
  if (adjust !== undefined) edit(base, GATE, adjust);
  const results = join(base, "..", "aletha-gate.json");
  const options = {
    cwd: base,
    root: pr,
    env: ENV,
    cliEntry: BIN,
    phase: "static",
    results,
  } as const;
  const { report } = await runGate(GATE, options);
  const { code, output, posted: runs } = await publish(results, headOf(dir));
  expect(code, `${report}${output}`).toBe(0);
  return { results, posted: runs, report };
}

const conclusions = (runs: readonly CheckRun[]) =>
  Object.fromEntries(runs.map(({ name, conclusion }) => [name.replace("aletha/", ""), conclusion]));

/** The gate config's text with each row passed through `adjust`; a row it gives null is dropped. */
function rows(text: string, adjust: (row: Record<string, unknown>) => object | null): string {
  const config = JSON.parse(text) as { checks: Record<string, unknown>[] };
  const checks = config.checks.flatMap((row) => adjust(row) ?? []);
  return `${JSON.stringify({ ...config, checks }, null, 2)}\n`;
}

/** What `init` 0.1.0 wrote: no `evidence` row, and no row with a `group`. */
const withoutGroups = (text: string): string =>
  rows(text, (row) =>
    row.id === "evidence"
      ? null
      : Object.fromEntries(Object.entries(row).filter(([key]) => key !== "group")),
  );

/** What makes a row of each group red; `evidence` leaves its proof uncaptured. */
const BREAK: Record<Exclude<GateGroup, "evidence">, (dir: string) => void> = {
  guardrails: (dir) => {
    edit(dir, CORRECTIONS, () => "not json\n");
  },
  "feature-map": (dir) => {
    edit(dir, MAP, (text) => text.replace("## Gotchas", "## Notes"));
  },
};

describe("the check runs of a repository `aletha init` set up", SPAWNS, () => {
  it("a red row fails its published check: all rows green post three times success", async () => {
    const { posted, report } = await published(green);
    expect(conclusions(posted), report).toEqual(ALL_GREEN);
  });

  it.each(GATE_GROUPS)("a red row fails its published check and no other: %s", async (group) => {
    const dir = repo();
    change(dir, group === "evidence" ? undefined : BREAK[group]);
    if (group !== "evidence") capture(dir);
    const { posted, report } = await published(dir);
    expect(conclusions(posted), report).toEqual({ ...ALL_GREEN, [group]: "failure" });
  });

  it.each(GATE_GROUPS)("an empty group is not satisfied: %s", async (group) => {
    const { posted, results } = await published(green, (text) =>
      rows(text, (row) => (row.group === group ? null : row)),
    );
    expect(conclusions(posted)).toEqual({ ...ALL_GREEN, [group]: "failure" });
    const run = posted.find(({ name }) => name === `aletha/${group}`);
    expect(run?.output.title).toBe(`no check in group ${group}`);
    // A results file that claims anything else for the empty group posts nothing at all.
    const honest = JSON.parse(readFileSync(results, "utf8")) as {
      groups: { group: string; conclusion: string }[];
    };
    for (const claim of ["neutral", "skipped", "success"]) {
      const groups = honest.groups.map((entry) =>
        entry.group === group ? { ...entry, conclusion: claim } : entry,
      );
      const forged = `${results}.${claim}`;
      writeFileSync(forged, JSON.stringify({ ...honest, groups }));
      expect(await publish(forged, headOf(green))).toMatchObject({ code: 1, posted: [] });
    }
  });

  it("a gate without groups, as 0.1.0 wrote it, fails all three with the row to add", async () => {
    const { posted } = await published(green, withoutGroups);
    expect(conclusions(posted)).toEqual(ALL_RED);
    const summaries = posted.map(({ output }) => output.summary);
    expect(summaries[0]).toContain('add `"group": "guardrails"` to the rows `skills`');
    expect(summaries[1]).toContain(
      '`{ "id": "evidence", "use": "aletha/evidence", "group": "evidence" }`',
    );
    expect(summaries[2]).toContain('add `"group": "feature-map"` to the rows `feature-map`');
  });
});

describe("aletha init on a gate config of the repository's own", () => {
  const steps = (dir: string): string[] => {
    const { code, out } = runInit({ root: dir, harness: "claude" });
    expect(code).toBe(0);
    return out.filter((line) => /^\d+\. No check of /.test(line));
  };

  it("names the missing groups, one next step each, and leaves the file as it was", () => {
    const dir = repo();
    expect(steps(dir)).toEqual([]);
    edit(dir, GATE, withoutGroups);
    const before = readFileSync(join(dir, GATE), "utf8");
    expect(steps(dir).map((line) => /in the group ([a-z-]+),/.exec(line)?.[1])).toEqual([
      ...GATE_GROUPS,
    ]);
    expect(readFileSync(join(dir, GATE), "utf8")).toBe(before);
    edit(dir, GATE, (text) =>
      rows(text, (row) => (row.id === "skills" ? { ...row, group: "guardrails" } : row)),
    );
    expect(steps(dir)).toHaveLength(2);
  });
});

/** The files the published 0.1.0 wrote (`fixtures/init/release-0.1.0.json`); it kept no manifest. */
const RELEASE = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../../fixtures/init/release-0.1.0.json"),
    "utf8",
  ),
) as { files: Record<string, string> };

/** A repository as `init` of 0.1.0 left it, nothing edited since. */
function release(): string {
  const dir = mkdtempSync(join(SCRATCH, "release-"));
  for (const [path, body] of Object.entries(RELEASE.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

describe("aletha update on a repository the published 0.1.0 set up", () => {
  const AT = { cli: "npx aletha", repo: "acme/app" };
  const missing = (out: readonly string[]) =>
    out.flatMap(
      (line) => /^missing: \S+ no check is in the group ([a-z-]+),/.exec(line)?.[1] ?? [],
    );
  const groupsOf = (dir: string) =>
    new Set(
      parseGateConfig(JSON.parse(readFileSync(join(dir, GATE), "utf8"))).checks.map(
        (row) => row.group,
      ),
    );

  it("keeps the unrecorded gate config, names each missing group, and --check stays red on it", () => {
    const dir = release();
    expect(readdirSync(join(dir, ".aletha"))).not.toContain("installed.json");
    const first = runUpdate({ root: dir, check: true, ...AT });
    expect(first.code).toBe(1);
    expect(missing(first.out)).toEqual([...GATE_GROUPS]);
    const written = runUpdate({ root: dir, ...AT });
    expect(written.err).toEqual([]);
    expect(missing(written.out)).toEqual([...GATE_GROUPS]);
    expect(readFileSync(join(dir, GATE), "utf8")).toBe(RELEASE.files[GATE]);
    // The manifest now records the kept file; that alone must not make it pass.
    const after = runUpdate({ root: dir, check: true });
    expect(after.code).toBe(1);
    expect(after.out.at(-1)).toBe(`update: behind: ${GATE}`);
    expect(missing(after.out)).toEqual([...GATE_GROUPS]);
  });

  it("goes green the way it prints: the unrecorded files moved away, then init", () => {
    const dir = release();
    const { out } = runUpdate({ root: dir, ...AT });
    const line = out.find((text) => text.startsWith("unrecorded: ")) ?? "";
    const paths = (/^unrecorded: (.+): no \.aletha\/installed\.json /.exec(line)?.[1] ?? "").split(
      ", ",
    );
    expect(paths).toEqual([
      ".agents/skills/create-verification-skill",
      ".aletha/policy.json",
      GATE,
      "eslint.config.ratchet.mjs",
      ".github/workflows/aletha.yml",
      "AGENTS.md",
    ]);
    expect(out).toContainEqual(
      expect.stringContaining("run npx aletha init --cli 'npx aletha' --repo acme/app,"),
    );
    for (const path of paths) rmSync(join(dir, path), { recursive: true });
    expect(runInit({ root: dir, ...AT }).code).toBe(0);
    expect(groupsOf(dir)).toEqual(new Set([undefined, ...GATE_GROUPS]));
    const check = runUpdate({ root: dir, check: true });
    expect(check.out.at(-1)).toBe("update: nothing is behind");
    expect(check.code).toBe(0);
  });

  it("goes green with the rows added by hand, and refuses a kept config the gate refuses", () => {
    const dir = release();
    runUpdate({ root: dir, ...AT });
    const group = (row: Record<string, unknown>) =>
      row.id === "ratchet" ? "guardrails" : row.id === "feature-map" ? "feature-map" : undefined;
    const added = { id: "evidence", use: "aletha/evidence", group: "evidence" };
    edit(dir, GATE, (text) => {
      const config = JSON.parse(rows(text, (row) => ({ ...row, group: group(row) }))) as {
        checks: object[];
      };
      return JSON.stringify({ ...config, checks: [...config.checks, added] });
    });
    // Today's AGENTS.md text names Aletha's rows the kept config has: update records it once more.
    expect(runUpdate({ root: dir, ...AT }).code).toBe(0);
    expect(runUpdate({ root: dir, check: true })).toMatchObject({ code: 0, err: [] });
    edit(dir, GATE, () => '{ "schema": 1 }');
    const refused = runUpdate({ root: dir, check: true });
    expect(refused.code).toBe(1);
    expect(refused.err[0]).toMatch(/^update: \.aletha\/gate\.json: checks/);
  });
});
