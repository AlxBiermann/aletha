import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FACTORY_WORKFLOWS } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryRepo, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runMerge } from "./merge.ts";
import type { MergeOptions } from "./merge.ts";

const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { factoryPolicy } = factoryRepo;
const { greenChecks, stubPull, stubSha } = githubStub;

afterEach(removeScenes);

type Scene = ReturnType<typeof scene>;

const merge = ({ context }: Scene, options: Partial<MergeOptions> = {}) =>
  reported(context, () => runMerge({ github: SNAPSHOT, ...options }, context));

const NATIVE = { ...factoryPolicy.autoMerge, mode: "native" };

function installPostMerge({ cwd }: Scene): void {
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  writeFileSync(join(cwd, FACTORY_WORKFLOWS.revert.path), "name: x\n");
}

const LOG = "audit/2026-12.jsonl";

describe("merges one", () => {
  it("at its judged head, with the policy's method and a line before and after", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash"]);
    expect(run.github.log()).toEqual(["merge merge #7 intended", "merge merge #7 done"]);
    expect(run.out).toEqual([`merge #7: ${run.github.tip}`]);
    const [line = ""] = run.github.audit?.get(LOG)?.split("\n") ?? [];
    expect(JSON.parse(line)).toMatchObject({
      head: stubPull(7).head,
      reason: "autoMerge.override by acme-lead on 2026-01-01",
    });
  });

  it("then judges the next one against the new tip, and each that waits says why", async () => {
    const run = scene();
    run.github.add(
      stubPull(7),
      stubPull(8, { files: [{ filename: "docs/a.md" }], threads: [false] }),
      stubPull(9),
    );
    const compared: string[] = [];
    const { fetch } = run.context;
    run.context.fetch = (url, init) => {
      if (url.pathname.includes("/compare/")) compared.push(url.pathname.slice(-83, -43));
      return fetch(url, init);
    };
    const checkout = run.github.tip;
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash", "merge #9 squash"]);
    expect(run.out[1]).toBe("wait #8: outside agentPaths: docs/a.md; 1 review thread(s) are open");
    const after = run.github.pull(7).mergeCommit;
    expect(compared).toEqual([checkout, after, after]);
  });

  it("directly in native mode too: it arms nothing and says so", async () => {
    const run = scene({ policy: { ...factoryPolicy, autoMerge: NATIVE } });
    run.github.add(stubPull(7, { mergeState: "BLOCKED" }), stubPull(8));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #8 squash"]);
    expect(run.out[0]).toContain("autoMerge.mode native is not used here");
  });

  it("with an override whose reason is longer than a line of the log takes", async () => {
    const level = {
      rule: "level:3",
      grantedBy: "acme-lead",
      grantedAt: "2026-12-20",
      until: "2026-12-30",
      reason: "long ".repeat(100),
      see: "docs/levels.md",
    };
    const autoMerge = { enabled: true, mode: "poll", method: "squash" };
    const run = scene({ policy: { ...factoryPolicy, autoMerge, overrides: [level] } });
    run.github.add(stubPull(7));
    expect(await merge(run)).toBe(0);
    expect(run.github.log().at(-1)).toBe("merge merge #7 done");
  });

  it("whose answer got lost is found merged, not merged twice", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    run.github.faults.set("PUT pulls/7/merge", () => {
      const tip = stubSha("lost");
      Object.assign(run.github.pull(7), { state: "MERGED", mergeCommit: tip });
      run.github.tip = tip;
      return null;
    });
    expect(await merge(run)).toBe(0);
    expect(run.github.log().at(-1)).toBe("merge merge #7 done");
    expect(run.out).toEqual([`merge #7: ${stubSha("lost")}`]);
  });

  it("starts the post-merge run whatever the title says, and tells a person when that fails", async () => {
    const run = scene();
    installPostMerge(run);
    run.github.add(stubPull(7, { title: "Tidy up [skip ci]" }));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash", "dispatch aletha-factory-revert.yml"]);

    run.github.add(stubPull(8));
    const refusal = { status: 403, json: { message: "Resource not accessible" } };
    const name = "POST actions/workflows/aletha-factory-revert.yml/dispatches";
    run.github.faults.set(name, () => refusal);
    run.github.tip = factoryRepo.gitAtTime(["rev-parse", "HEAD"], { ...run, at: new Date() });
    expect(await merge(run)).toBe(1);
    expect(run.github.pull(8).state).toBe("MERGED");
    expect(run.err[0]).toContain("the post-merge run after #8 did not start");
    expect(run.github.issues[0]?.body).toContain("the post-merge run after #8 did not start");
  });
});

describe("merges nothing", () => {
  it("when the head moves between the judgement and the merge", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    const answer = () => ({ status: 409, json: { message: "Head branch was modified" } });
    run.github.faults.set("PUT pulls/7/merge", answer);
    expect(await merge(run)).toBe(0);
    expect(run.github.log()).toEqual(["merge merge #7 intended", "merge merge #7 failed"]);
    expect(run.out[0]).toMatch(/^wait #7: .*409 Head branch was modified/);
  });

  it("when a rule stands against it: 405 and 403 are answers, sent once", async () => {
    for (const status of [405, 403]) {
      const run = scene();
      run.github.add(stubPull(7));
      let calls = 0;
      run.github.faults.set("PUT pulls/7/merge", () => {
        calls += 1;
        return { status, json: { message: "Repository rule violations found" } };
      });
      expect(await merge(run)).toBe(0);
      expect(calls).toBe(1);
      expect(run.out[0]).toContain(`${String(status)} Repository rule violations found`);
      expect(run.github.pull(7).state).toBe("OPEN");
    }
  });

  it.each<[string, Parameters<typeof scene>[0], string]>([
    ["without a snapshot", { snapshot: null }, "there is no snapshot"],
    ["with one of three days ago", { snapshot: { hoursOld: 72 } }, "more than two days ago"],
    ["with one from the future", { snapshot: { hoursOld: -2 } }, "in the future"],
    ["with another repository's", { snapshot: { repo: "acme/other" } }, "of acme/other"],
    [
      "while the required checks are unread",
      { snapshot: { unread: ["ruleset"] } },
      "which checks the default branch requires was not read",
    ],
    ["after a demotion", { reverted: 2 }, "the demotion rule holds"],
    [
      "when it is switched off",
      { automations: { schema: 1, automations: {} } },
      "the automation merge is off",
    ],
  ])("%s", async (_name, options, why) => {
    const run = scene(options);
    run.github.add(stubPull(7));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual([]);
    expect(run.github.log()).toEqual([]);
    expect(run.out[0]).toContain(why);
  });

  it("while the watch's issue is open; an outsider's with the same words changes nothing", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    const issue = {
      title: "x",
      labels: ["aletha-demotion"],
      body: "<!-- aletha:demotion off -->\n",
    };
    run.github.issues.push({ number: 40, ...issue, bot: false, association: "NONE" });
    await merge(run, { dryRun: true });
    expect(run.out).toEqual(["merge #7: dry run, would merge"]);
    run.github.issues.push({ number: 41, ...issue, bot: true, association: "NONE" });
    await merge(run);
    expect(run.out.at(-1)).toContain("switched off until a person closes #41");
    expect(run.github.writes).toEqual([]);
  });

  it("when the audit log cannot be written: no record, no merge, exit 1", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    const refusal = { status: 403, json: { message: "Resource not accessible by integration" } };
    run.github.faults.set(`PUT contents/${LOG}`, () => refusal);
    expect(await merge(run)).toBe(1);
    expect(run.github.writes).toEqual([]);
    expect(run.err.join("\n")).toContain("contents: write");
  });

  it("by a policy or an automations file nobody merged", async () => {
    for (const file of [".aletha/policy.json", ".aletha/automations.json"]) {
      const run = scene();
      run.github.add(stubPull(7));
      writeFileSync(join(run.cwd, file), `${JSON.stringify(factoryPolicy)}\n`);
      expect(await merge(run)).toBe(1);
      expect(run.err).toEqual([expect.stringContaining("only merged rules count")]);
      expect(run.github.writes).toEqual([]);
    }
  });

  it("from a checkout that is not the default branch's tip", async () => {
    const run = scene();
    run.github.add(stubPull(7));
    run.github.tip = stubSha("someone merged");
    expect(await merge(run)).toBe(0);
    expect(run.out[0]).toContain("the default branch moved since the checkout");
    expect(run.github.writes).toEqual([]);
  });

  it("while it cannot read one: the others are judged, a fork is not compared", async () => {
    const run = scene();
    run.github.add(stubPull(6, { fork: true }), stubPull(7), stubPull(8));
    const missing = () => ({ status: 404, json: { message: "Not Found" } });
    for (const number of [6, 7]) {
      const { head } = run.github.pull(number);
      run.github.faults.set(`GET compare/${run.github.tip}...${head}`, missing);
    }
    expect(await merge(run)).toBe(1);
    expect(run.github.writes).toEqual(["merge #8 squash"]);
    expect(run.out[0]).toBe("wait #6: its head is in another repository");
    expect(run.out[1]).toBe("wait #7: nothing was done: GitHub refused it with 404");
  });

  it("over a log with a line nobody can read", async () => {
    for (const file of ["audit/2026-11.jsonl", LOG]) {
      const run = scene();
      run.github.audit?.set(file, "garbage\n");
      run.github.add(stubPull(7));
      expect(await merge(run)).toBe(1);
      expect(run.github.writes).toEqual([]);
      expect(run.err[0]).toContain("the audit log is invalid");
    }
  });

  it("by rules behind a link, whose target is an ordinary file", async () => {
    const run = scene();
    const place = { ...run, at: run.context.now() };
    mkdirSync(join(run.cwd, "src"), { recursive: true });
    renameSync(join(run.cwd, ".aletha/policy.json"), join(run.cwd, "src/policy.json"));
    symlinkSync("../src/policy.json", join(run.cwd, ".aletha/policy.json"));
    run.github.tip = factoryRepo.commitFiles(["link"], {}, place);
    run.github.add(stubPull(7, { files: [{ filename: "src/policy.json" }] }));
    expect(await merge(run)).toBe(1);
    expect(run.err).toEqual([expect.stringContaining(".aletha/policy.json is no regular file")]);
    expect(run.github.writes).toEqual([]);
  });

  it("more after a merge that landed on another commit than the judged one", async () => {
    const run = scene();
    run.github.add(stubPull(7), stubPull(8));
    const merged = stubSha("merge of 7");
    run.github.onMerge = () => {
      const parent = stubSha("someone merged paused: true");
      run.github.landed.set(merged, { parent, message: "Change 7" });
      return merged;
    };
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash"]);
    expect(run.out[1]).toBe("wait #8: the default branch moved; the next run judges it");
  });

  it("more after a revert, which can lift the rate over the threshold", async () => {
    const run = scene();
    run.github.add(stubPull(7, { title: 'Revert "Change 25" (#25)' }), stubPull(8));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash"]);
    expect(run.out[1]).toBe("wait #8: a revert was merged; the next run judges the level again");
  });

  it("more once the watch opened its issue during the run", async () => {
    const run = scene();
    run.github.add(stubPull(7), stubPull(8), stubPull(9));
    run.github.intercept = (name) => {
      if (name !== "PUT pulls/7/merge") return undefined;
      const body = "<!-- aletha:demotion off -->\n";
      const issue = { number: 41, title: "x", labels: ["aletha-demotion"], body };
      run.github.issues.push({ ...issue, bot: true, association: "NONE" });
      return undefined;
    };
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #7 squash"]);
    expect(run.out.slice(1)).toEqual([
      "wait #8: the watch switched auto-merge off",
      "wait #9: the watch switched auto-merge off",
    ]);
  });

  it("while GitHub does not know or a rule waits in poll mode, and in a dry run", async () => {
    const run = scene();
    run.github.add(
      stubPull(6, { mergeState: "UNKNOWN" }),
      stubPull(7, { mergeState: "BLOCKED" }),
      stubPull(8),
    );
    expect(await merge(run, { dryRun: true })).toBe(0);
    expect(run.out).toEqual([
      "wait #6: GitHub does not merge it now (unknown)",
      "wait #7: GitHub does not merge it now (blocked)",
      "merge #8: dry run, would merge",
    ]);
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
  });

  it("with a check that is not green or a file under a protected path", async () => {
    const run = scene();
    const [first, ...rest] = greenChecks();
    run.github.add(
      stubPull(7, { checks: [{ name: "aletha/guardrails", conclusion: "NEUTRAL" }, ...rest] }),
      stubPull(8, { files: [{ filename: "src/a.ts", previous_filename: "tools/a.ts" }] }),
    );
    expect(first?.name).toBe("aletha/guardrails");
    await merge(run);
    expect(run.out).toEqual([
      "wait #7: the check aletha/guardrails is not a success",
      "wait #8: protected by the policy: tools/a.ts",
    ]);
  });
});

describe("leaves alone", () => {
  it("the revert of the factory: after a green fix, or with the revert switched off", async () => {
    const run = scene();
    const headRef = "aletha/revert-1234567";
    run.github.add(stubPull(7, { headRef, title: 'Revert "Break it" (#30)' }), stubPull(8));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #8 squash"]);
    expect(run.out[0]).toContain("wait #7: only `factory revert`");
  });

  it("what a person armed: it merges when it may, and else says why not", async () => {
    const run = scene();
    const armed = { armed: true };
    run.github.add(stubPull(8, { ...armed, threads: [false] }), stubPull(9, armed));
    expect(await merge(run)).toBe(0);
    expect(run.github.writes).toEqual(["merge #9 squash"]);
    expect(run.github.pull(8).armed).toBe(true);
    expect(run.out[0]).toBe("wait #8: 1 review thread(s) are open");
  });

  it("an entry of its issue: a later problem is added, the same one is not", async () => {
    const run = scene();
    installPostMerge(run);
    const lost = (number: number) => {
      run.github.add(stubPull(number));
      run.github.faults.set(`PUT pulls/${String(number)}/merge`, () => null);
    };
    lost(7);
    expect(await merge(run)).toBe(1);
    expect(await merge(run)).toBe(1);
    run.github.pull(7).state = "CLOSED";
    lost(8);
    expect(await merge(run)).toBe(1);
    const [issue, ...others] = run.github.issues;
    expect(others).toEqual([]);
    expect(issue?.body.match(/#7 may have been merged/g)).toHaveLength(1);
    expect(issue?.body).toContain("#8 may have been merged");
  });
});
