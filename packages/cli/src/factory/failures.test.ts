import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FACTORY_WORKFLOWS } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryMainLine, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runMerge } from "./merge.ts";
import { runRevert } from "./revert.ts";
import { runWatch } from "./watch.ts";

// The table "When a call fails" in docs/architecture/factory.md against the code. Every call the
// commands make in these scenes needs a row; and for every row the call breaks off for good, and the
// command ends in the state, with the issue and with the exit code the row names.
const DOC = resolve(import.meta.dirname, "../../../../docs/architecture/factory.md");
const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { RESULT, mainLine, measured } = factoryMainLine;
const { greenChecks, stubPull } = githubStub;
type Stub = InstanceType<typeof githubStub.GithubStub>;

afterEach(removeScenes);

interface Row {
  readonly call: string;
  readonly issue: string;
  readonly exit: number;
}

/** The rows of the documented table. */
function documented(): Row[] {
  const text = readFileSync(DOC, "utf8");
  const section = text.slice(text.indexOf("## When a call fails"));
  const lines = section.slice(0, section.indexOf("\n## ", 5)).split("\n");
  return lines
    .filter((line) => /^\| `(?:merge|watch|revert)`/.test(line))
    .map((line) => {
      const [, command = "", call = "", , issue = "", exit = ""] = line
        .split("|")
        .map((cell) => cell.trim().replaceAll("`", ""));
      return { call: `${command}: ${call}`, issue: issue === "–" ? "" : issue, exit: Number(exit) };
    });
}

/** One name per call: an audit write by its line, a query by its pull request, commits without ids. */
function nameOf(name: string, body: githubStub.Body): string {
  if (name.startsWith("PUT contents/audit/")) {
    const text = Buffer.from(String(body.content), "base64").toString("utf8");
    const entry = JSON.parse(text.trim().split("\n").at(-1) ?? "{}") as Record<string, string>;
    return `LINE ${String(entry.action)} ${String(entry.outcome)}`;
  }
  if (name === "query") {
    const number = body.variables?.number;
    return `query ${typeof number === "number" ? String(number) : "open"}`;
  }
  return name.replaceAll(/[0-9a-f]{40}/g, "<sha>");
}

interface Scene {
  readonly github: Stub;
  readonly context: ReturnType<typeof scene>["context"];
  readonly go: () => Promise<number>;
  readonly remote?: string;
}

function installed(options?: Parameters<typeof scene>[0]) {
  const run = scene(options);
  mkdirSync(join(run.cwd, ".github/workflows"), { recursive: true });
  writeFileSync(join(run.cwd, FACTORY_WORKFLOWS.revert.path), "name: x\n");
  return run;
}

function merging(): Scene {
  const run = installed();
  run.github.add(stubPull(7), stubPull(8));
  const go = () => reported(run.context, () => runMerge({ github: SNAPSHOT }, run.context));
  return { github: run.github, context: run.context, go };
}

/** The first act on a repository: there is no log yet. */
function firstMerge(): Scene {
  const made = merging();
  made.github.audit = null;
  return made;
}

/** A merge whose post-merge run does not start, so that a person has to be told. */
function mergeTells(): Scene {
  const made = merging();
  const path = "POST actions/workflows/aletha-factory-revert.yml/dispatches";
  made.github.faults.set(path, () => null);
  return made;
}

const watching = (options: Parameters<typeof scene>[0]) => (): Scene => {
  const run = scene(options);
  const armed = { mergeState: "BLOCKED", armed: true };
  run.github.add(stubPull(1, armed), stubPull(2, armed));
  const go = () => reported(run.context, () => runWatch({ github: SNAPSHOT }, run.context));
  return { github: run.github, context: run.context, go };
};
const demoted = watching({ reverted: 2 });

function recovering(): Scene {
  const made = watching({})();
  const body = "<!-- aletha:demotion off -->\nx\n";
  const issue = { number: 41, title: "x", labels: ["aletha-demotion"], body };
  made.github.issues.push({ ...issue, bot: true, association: "NONE" });
  return made;
}

function reverting(): Scene {
  const run = mainLine();
  measured(run, run.commit);
  const options = { commit: run.commit, results: RESULT };
  const go = () => reported(run.context, () => runRevert(options, run.context));
  return { github: run.github, context: run.context, go, remote: run.remote };
}

/** A revert GitHub refuses to merge, so that a person has to be told. */
function revertTells(): Scene {
  const made = reverting();
  const no = { status: 405, json: { message: "no" } };
  made.github.faults.set("PUT pulls/901/merge", () => no);
  return made;
}

const merged = (github: Stub) => github.writes.filter((write) => write.startsWith("merge"));
const started = (github: Stub) => github.writes.filter((write) => write.startsWith("dispatch"));
const armed = (github: Stub) =>
  [...github.pulls.values()].filter((pull) => pull.armed).map(({ number }) => number);
const body = (github: Stub) => github.issues.at(-1)?.body ?? "";

const only =
  (...numbers: number[]) =>
  (github: Stub) => {
    expect(merged(github)).toEqual(numbers.map((number) => `merge #${String(number)} squash`));
  };
const says =
  (...texts: string[]) =>
  (github: Stub) => {
    only()(github);
    for (const text of texts) expect(body(github)).toContain(text);
  };

interface Case {
  readonly make: () => Scene;
  /** The calls of the row, by `nameOf`. */
  readonly calls: RegExp;
  /** Which of them breaks, where one is enough to see the state. */
  readonly breaks?: RegExp;
  /** What breaks it instead, where it is no call to GitHub's API. */
  readonly spoil?: (made: Scene) => void;
  readonly state: (github: Stub) => void;
}

const NONE = /^$/;
const LOG_CALLS = /^(?:GET contents\/audit\/|GET git\/ref\/|POST git\/)/;

const CASES: Readonly<Record<string, Case>> = {
  "merge: list the open pull requests": { make: merging, calls: /^query open$/, state: only() },
  "merge: read the watch's issue": { make: merging, calls: /^GET issues$/, state: only() },
  "merge: read a pull request": {
    make: merging,
    calls: /^query \d+$|^GET compare\//,
    breaks: /^query 7$/,
    state: only(8),
  },
  "merge: read or start the audit log": { make: firstMerge, calls: LOG_CALLS, state: only() },
  "merge: write the line before a merge": {
    make: merging,
    calls: /^LINE merge intended$/,
    state: only(),
  },
  "merge: merge": {
    make: merging,
    calls: /^PUT pulls\/\d+\/merge$/,
    state: (github) => {
      only()(github);
      expect(started(github)).toHaveLength(1);
      expect(github.log()[0]).toBe("merge merge #7 intended");
      expect(github.log().some((line) => /#7 (?:done|failed)/.test(line))).toBe(false);
    },
  },
  "merge: start the post-merge run": {
    make: merging,
    calls: /^POST actions\//,
    state: only(7, 8),
  },
  "merge: write the line after a merge": {
    make: merging,
    calls: /^LINE merge done$/,
    state: (github) => {
      only(7)(github);
      expect(started(github)).toHaveLength(1);
    },
  },
  "merge: read what the merge landed on": {
    make: merging,
    calls: /^GET git\/commits\//,
    state: only(7),
  },
  "merge: write the issue": { make: mergeTells, calls: /^POST issues$/, state: only(7, 8) },
  "merge: write the line after the issue": {
    make: mergeTells,
    calls: /^LINE notify done$/,
    state: only(7, 8),
  },
  "watch: read the default branch": {
    make: demoted,
    calls: /^GET $|^GET compare\//,
    state: (github) => {
      expect(armed(github)).toEqual([]);
    },
  },
  "watch: list the armed pull requests": {
    make: demoted,
    calls: /^query open$/,
    state: says("GitHub did not list the armed pull requests"),
  },
  "watch: disarm": {
    make: demoted,
    calls: /^disable$/,
    state: (github) => {
      expect(armed(github)).toEqual([1, 2]);
      expect(body(github)).toContain("GitHub did not disarm #1, #2");
    },
  },
  "watch: write a line": {
    make: demoted,
    calls: new RegExp(`${LOG_CALLS.source}|^LINE (?:disarm|notify) done$`),
    state: (github) => {
      expect(armed(github)).toEqual([]);
    },
  },
  "watch: read or write the issue": {
    make: demoted,
    calls: /^(?:GET|POST) issues$/,
    state: (github) => {
      expect(armed(github)).toEqual([]);
    },
  },
  "watch: say in the issue that the cause is gone": {
    make: recovering,
    calls: /^PATCH issues\/41$/,
    state: (github) => {
      expect(github.comments.size).toBe(0);
      expect(body(github)).not.toContain("The cause is gone");
    },
  },
  "watch: comment that the cause is gone": {
    make: recovering,
    calls: /^POST issues\/41\/comments$/,
    state: (github) => {
      expect(body(github)).toContain("The cause is gone");
    },
  },
  "revert: read the default branch": { make: reverting, calls: /^GET $/, state: says() },
  "revert: clone the repository": {
    make: reverting,
    calls: NONE,
    spoil: ({ remote = "" }) => {
      rmSync(remote, { recursive: true, maxRetries: 3 });
    },
    state: says(),
  },
  "revert: record the result": { make: reverting, calls: /^POST statuses\//, state: says() },
  "revert: read the recorded results": {
    make: reverting,
    calls: /^GET commits\/<sha>\/status$/,
    state: says(),
  },
  "revert: read the change's pull request": {
    make: reverting,
    calls: /^query 30$/,
    state: says(),
  },
  "revert: take the change up": {
    make: reverting,
    calls: new RegExp(`${LOG_CALLS.source}|^LINE revert intended$`),
    state: says(),
  },
  "revert: push the branch": {
    make: reverting,
    calls: NONE,
    spoil: ({ remote = "" }) => {
      writeFileSync(join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    },
    state: says("could not be pushed"),
  },
  "revert: write the line before opening": {
    make: reverting,
    calls: /^LINE open-pr intended$/,
    state: says("the revert is on the branch `aletha/revert-"),
  },
  "revert: open the pull request": {
    make: reverting,
    calls: /^POST pulls$|^GET pulls$/,
    breaks: /^POST pulls$/,
    state: says("GitHub did not say whether", "the revert is on the branch `aletha/revert-"),
  },
  "revert: write the line after opening": {
    make: reverting,
    calls: /^LINE open-pr done$/,
    state: only(901),
  },
  "revert: read its checks": {
    make: reverting,
    calls: /^query 901$/,
    state: says("look at the revert #901"),
  },
  "revert: read the main line again before the merge": {
    make: reverting,
    calls: NONE,
    // Gone from the last look at the checks on; the stub needs it back for the next request.
    spoil: ({ context, remote = "" }) => {
      const { fetch } = context;
      context.fetch = async (url, init) => {
        if (existsSync(`${remote}-away`)) renameSync(`${remote}-away`, remote);
        const answer = await fetch(url, init);
        const looked = typeof init.body === "string" && init.body.includes('"number":901');
        if (looked) renameSync(remote, `${remote}-away`);
        return answer;
      };
    },
    state: says("look at the revert #901"),
  },
  "revert: merge it": {
    make: reverting,
    calls: /^PUT pulls\/901\/merge$/,
    state: says("whether the revert was merged is not known", "look at the revert #901"),
  },
  "revert: write the line after the merge": {
    make: reverting,
    calls: /^LINE revert (?:done|failed)$/,
    state: (github) => {
      only(901)(github);
      expect(github.comments.get(30)).toHaveLength(1);
    },
  },
  "revert: tell the author": {
    make: reverting,
    calls: /^(?:GET|POST) issues\/30\/comments$/,
    state: (github) => {
      only(901)(github);
      expect(body(github)).toContain("it is reverted, but its author was not told on #30");
    },
  },
  "revert: read or write the issue": {
    make: revertTells,
    calls: /^(?:GET|POST) issues$/,
    state: only(),
  },
  "revert: write the line after the issue": {
    make: revertTells,
    calls: /^LINE notify done$/,
    state: says("look at the revert #901"),
  },
};

const SCENES = { merging, firstMerge, mergeTells, demoted, recovering, reverting, revertTells };

describe("when a call fails", () => {
  const rows = documented();

  it("every documented row has a case, and every case a row", () => {
    expect(rows.map(({ call }) => call)).toEqual(Object.keys(CASES));
  });

  it.each(Object.entries(SCENES))("every call of %s has a row", async (name, make) => {
    const { github, go } = make();
    const seen = new Set<string>();
    github.intercept = (call, sent) => {
      seen.add(nameOf(call, sent));
      return undefined;
    };
    await go();
    const command = /merg/i.test(name) ? "merge" : name.startsWith("revert") ? "revert" : "watch";
    const known = Object.entries(CASES).filter(([row]) => row.startsWith(command));
    const without = [...seen].filter((call) => !known.some(([, { calls }]) => calls.test(call)));
    expect(seen.size).toBeGreaterThan(5);
    expect(without).toEqual([]);
  });

  it.each(rows)("$call", async ({ call, issue, exit }) => {
    const found = CASES[call];
    if (found === undefined) throw new Error(`no case for ${call}`);
    const { make, calls, breaks = calls, spoil, state } = found;
    const made = make();
    spoil?.(made);
    let broken = 0;
    made.github.intercept = (name, sent) => {
      if (!breaks.test(nameOf(name, sent))) return undefined;
      broken += 1;
      return null;
    };
    const code = await made.go();
    expect(broken > 0 || spoil !== undefined).toBe(true);
    state(made.github);
    const labels = made.github.issues.filter(({ number }) => number > 900).map((one) => one.labels);
    expect(labels.flat().join()).toBe(issue);
    expect(code).toBe(exit);
  });

  it("a revert that was cut off and told nobody: the next run opens the issue", async () => {
    const { github, go } = reverting();
    github.intercept = (name) => (/^POST (?:pulls|issues)$/.test(name) ? null : undefined);
    expect(await go()).toBe(1);
    expect(github.issues).toEqual([]);
    github.intercept = () => undefined;
    expect(await go()).toBe(1);
    expect(body(github)).toContain("nothing is reverted twice");
    expect(merged(github)).toEqual([]);
  });

  it("a green result that cannot be recorded or read is exit 1 without an issue", async () => {
    for (const call of [/^POST statuses/, /^GET $/, /^GET commits/]) {
      const run = mainLine();
      measured(run, run.commit, ["pass"]);
      run.github.intercept = (name) => (call.test(name) ? null : undefined);
      const options = { commit: run.commit, results: RESULT };
      expect(await reported(run.context, () => runRevert(options, run.context))).toBe(1);
      expect(run.github.issues).toEqual([]);
    }
  });

  it("GitHub opened the revert and its answer got lost: it is found and merged", async () => {
    const { github, go } = reverting();
    let headRef = "";
    github.intercept = (name, { head }) => {
      if (name !== "POST pulls") return undefined;
      headRef = String(head);
      github.add(stubPull(77, { headRef, checks: greenChecks() }));
      return null;
    };
    expect(await go()).toBe(0);
    expect(headRef).toMatch(/^aletha\/revert-/);
    expect(merged(github)).toEqual(["merge #77 squash"]);
  });
});
