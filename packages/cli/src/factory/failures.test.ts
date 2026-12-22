import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FACTORY_WORKFLOWS } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryMainLine, factoryRepo, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runMerge } from "./merge.ts";
import { runRevert } from "./revert.ts";
import { runWatch } from "./watch.ts";

// Every row of the table "When a call fails" in docs/architecture/factory.md: the call breaks off for
// good, and the command ends in the state the row names, with the issue and the exit code it names.
const DOC = resolve(import.meta.dirname, "../../../../docs/architecture/factory.md");
const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { RESULT, mainLine, measured } = factoryMainLine;
const { greenChecks, stubPull } = githubStub;
type Stub = InstanceType<typeof githubStub.GithubStub>;
type Body = githubStub.Body;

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

/** What an audit write's line says, `<action> <outcome>`; empty for another call. */
function auditLine(name: string, body: Body): string {
  if (!name.startsWith("PUT contents/audit/")) return "";
  const text = Buffer.from(String(body.content), "base64").toString("utf8");
  const { action, outcome } = JSON.parse(text.trim().split("\n").at(-1) ?? "{}") as Record<
    string,
    string
  >;
  return `${String(action)} ${String(outcome)}`;
}

type Breaks = (name: string, body: Body, github: Stub) => boolean;

function breakCalls(github: Stub, breaks: Breaks): void {
  github.intercept = (name, body) => (breaks(name, body, github) ? null : undefined);
}

const waits = { mergeState: "BLOCKED" };
const native = {
  ...factoryRepo.factoryPolicy,
  autoMerge: { ...factoryRepo.factoryPolicy.autoMerge, mode: "native" },
};
const LOG = "audit/2026-12.jsonl";
const armedBefore = (number: number) =>
  `${JSON.stringify({
    schema: 1,
    at: "2026-12-22T08:00:00.000Z",
    run: "7.1",
    automation: "merge",
    action: "arm",
    subject: `#${String(number)}`,
    head: stubPull(number).head,
    level: 3,
    policy: "b".repeat(64),
    outcome: "done",
    reason: "earlier",
  })}\n`;

interface Ended {
  readonly github: Stub;
  readonly code: number;
}
type Case = readonly [run: () => Promise<Ended>, state: (github: Stub) => void];

/** Two pull requests this automation armed that no longer qualify, one to merge and one after it. */
async function merging(breaks: Breaks, policy: object = factoryRepo.factoryPolicy): Promise<Ended> {
  const run = scene({ policy });
  mkdirSync(join(run.cwd, ".github/workflows"), { recursive: true });
  writeFileSync(join(run.cwd, FACTORY_WORKFLOWS.revert.path), "name: x\n");
  const lost = { ...waits, armed: true, threads: [false] };
  run.github.audit?.set(LOG, armedBefore(1) + armedBefore(2));
  run.github.add(stubPull(1, lost), stubPull(2, lost), stubPull(7), stubPull(8));
  breakCalls(run.github, breaks);
  const options = { github: SNAPSHOT, workflowToken: true } as const;
  const code = await reported(run.context, () => runMerge(options, run.context));
  return { github: run.github, code };
}

async function arming(breaks: Breaks): Promise<Ended> {
  const run = scene({ policy: native });
  run.github.add(stubPull(7, waits));
  breakCalls(run.github, breaks);
  const code = await reported(run.context, () => runMerge({ github: SNAPSHOT }, run.context));
  return { github: run.github, code };
}

async function watching(breaks: Breaks): Promise<Ended> {
  const run = scene({ reverted: 2 });
  const armed = { ...waits, armed: true };
  run.github.add(stubPull(1, armed), stubPull(2, armed), stubPull(3, armed));
  breakCalls(run.github, breaks);
  const code = await reported(run.context, () => runWatch({ github: SNAPSHOT }, run.context));
  return { github: run.github, code };
}

async function reverting(
  breaks: Breaks,
  spoil = null as ((remote: string) => void) | null,
): Promise<Ended> {
  const run = mainLine();
  spoil?.(run.remote);
  measured(run, run.commit);
  breakCalls(run.github, breaks);
  const options = { commit: run.commit, results: RESULT };
  const code = await reported(run.context, () => runRevert(options, run.context));
  return { github: run.github, code };
}

const armedOnes = (github: Stub) =>
  [...github.pulls.values()].filter(({ armed }) => armed).map(({ number }) => number);
const mergedOnes = (github: Stub) => github.writes.filter((write) => write.startsWith("merge"));
/** Nothing that must not merge is armed, and exactly `numbers` were merged. */
const settled =
  (...numbers: number[]) =>
  (github: Stub) => {
    expect(armedOnes(github)).toEqual([]);
    expect(mergedOnes(github)).toEqual(numbers.map((number) => `merge #${String(number)} squash`));
  };
const DISPATCH = "actions/workflows/aletha-factory-revert.yml/dispatches";
const dispatched = (github: Stub) =>
  github.writes.filter((write) => write.startsWith("dispatch")).length;
const line =
  (what: string): Breaks =>
  (name, body) =>
    auditLine(name, body) === what;
const pullQuery =
  (number: number): Breaks =>
  (name, body) =>
    name === "query" && body.variables?.number === number;

const CASES: Readonly<Record<string, Case>> = {
  "merge: read a pull request": [() => merging(pullQuery(1)), settled(7, 8)],
  "merge: read the watch's issue": [() => merging((name) => name === "GET issues"), settled()],
  "merge: read the audit log": [
    () => merging((name) => name.startsWith("GET contents/audit/")),
    settled(),
  ],
  "merge: write the line before a merge": [() => merging(line("merge intended")), settled()],
  "merge: merge": [
    () => merging((name) => name === "PUT pulls/7/merge"),
    (github) => {
      settled()(github);
      expect(dispatched(github)).toBe(1);
      expect(github.log().filter((entry) => entry.includes("#7"))).toEqual([
        "merge merge #7 intended",
      ]);
    },
  ],
  "merge: read what the merge landed on": [
    () => merging((name) => name.startsWith("GET git/commits/")),
    settled(7),
  ],
  "merge: write the line after a merge": [
    () => merging(line("merge done")),
    (github) => {
      settled(7)(github);
      expect(dispatched(github)).toBe(1);
    },
  ],
  "merge: start the post-merge run": [
    () => merging((name) => name === `POST ${DISPATCH}`),
    settled(7, 8),
  ],
  "merge: arm": [
    () =>
      arming((name, _body, github) => {
        // GitHub armed it and the answer got lost.
        if (name === "enable") github.pull(7).armed = true;
        return name === "enable";
      }),
    settled(),
  ],
  "merge: write the line after an arming": [() => arming(line("arm done")), settled()],
  "merge: disarm": [
    () => merging((name, body) => name === "disable" && body.variables?.id === "PR_1"),
    (github) => {
      expect(armedOnes(github)).toEqual([1]);
      expect(github.issues[0]?.body).toContain("#1 may still be armed");
    },
  ],
  "merge: write the line after a disarming": [() => merging(line("disarm done")), settled(7, 8)],
  "watch: list the armed pull requests": [
    () => watching((name) => name === "query"),
    (github) => {
      expect(github.issues[0]?.body).toContain("GitHub did not list the armed pull requests");
    },
  ],
  "watch: disarm": [
    () => watching((name, body) => name === "disable" && body.variables?.id === "PR_1"),
    (github) => {
      expect(armedOnes(github)).toEqual([1]);
      expect(github.issues[0]?.body).toContain("GitHub did not disarm #1");
    },
  ],
  "watch: write a line": [() => watching((name) => name.startsWith("PUT contents/")), settled()],
  "watch: write the issue": [() => watching((name) => name === "POST issues"), settled()],
  "revert: record the result": [
    () => reverting((name) => name.startsWith("POST statuses/")),
    settled(),
  ],
  "revert: take the change up": [() => reverting(line("revert intended")), settled()],
  "revert: clone the repository": [
    () =>
      reverting(
        () => false,
        (remote) => {
          rmSync(remote, { recursive: true, maxRetries: 3 });
        },
      ),
    settled(),
  ],
  "revert: push the branch": [
    () =>
      reverting(
        () => false,
        (remote) => {
          writeFileSync(join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        },
      ),
    settled(),
  ],
  "revert: open the pull request": [
    () => reverting((name) => name === "POST pulls"),
    (github) => {
      settled()(github);
      expect(github.issues[0]?.body).toContain("GitHub did not say whether it opened the revert");
    },
  ],
  "revert: read its checks": [
    () => reverting(pullQuery(901)),
    (github) => {
      settled()(github);
      expect(github.issues[0]?.body).toContain("look at the revert #901");
    },
  ],
  "revert: merge it": [
    () => reverting((name) => name === "PUT pulls/901/merge"),
    (github) => {
      settled()(github);
      expect(github.issues[0]?.body).toContain("whether the revert was merged is not known");
      expect(github.issues[0]?.body).toContain("look at the revert #901");
    },
  ],
  "revert: write the line after the merge": [() => reverting(line("revert done")), settled(901)],
  "revert: tell the author": [
    () => reverting((name) => name === "POST issues/30/comments"),
    settled(901),
  ],
  "revert: write the issue": [
    () => reverting((name) => name === "POST pulls" || name === "POST issues"),
    settled(),
  ],
};

describe("when a call fails", () => {
  const rows = documented();

  it("every documented row has a case, and every case a row", () => {
    expect(rows.map(({ call }) => call)).toEqual(Object.keys(CASES));
  });

  it.each(rows)("$call", async ({ call, issue, exit }) => {
    const [run, state] = CASES[call] ?? [];
    if (run === undefined || state === undefined) throw new Error(`no case for ${call}`);
    const { github, code } = await run();
    state(github);
    expect(github.issues.flatMap(({ labels }) => labels).join()).toBe(issue);
    expect(code).toBe(exit);
  });

  it("a revert that was cut off and told nobody: the next run opens the issue", async () => {
    const run = mainLine();
    measured(run, run.commit);
    const options = { commit: run.commit, results: RESULT };
    const again = () => reported(run.context, () => runRevert(options, run.context));
    breakCalls(run.github, (name) => name === "POST pulls" || name === "POST issues");
    expect(await again()).toBe(1);
    expect(run.github.issues).toEqual([]);
    run.github.intercept = () => undefined;
    expect(await again()).toBe(1);
    expect(run.github.issues[0]?.body).toContain("nothing is reverted twice");
    expect(mergedOnes(run.github)).toEqual([]);
  });

  it("GitHub opened the revert and its answer got lost: it is found and merged", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("POST pulls", () => {
      const headRef = `aletha/revert-${run.commit.slice(0, 7)}`;
      run.github.add(stubPull(77, { headRef, checks: greenChecks() }));
      return null;
    });
    const options = { commit: run.commit, results: RESULT };
    expect(await reported(run.context, () => runRevert(options, run.context))).toBe(0);
    expect(mergedOnes(run.github)).toEqual(["merge #77 squash"]);
  });
});
