import { auditText, changeRows, parseAuditLog } from "@aletha/core";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFirstParentLog } from "../metrics/index.ts";
import { factoryMainLine, factoryRepo, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runRevert } from "./revert.ts";
import type { RevertOptions } from "./revert.ts";

const { removeScenes } = factoryScene;
const { commitFiles } = factoryRepo;
const { RESULT, mainLine, measured } = factoryMainLine;
const { greenChecks, stubPull } = githubStub;
afterEach(removeScenes);

const LOG = "audit/2026-12.jsonl";

type MainLine = ReturnType<typeof mainLine>;

const revert = (run: MainLine, options: Partial<RevertOptions> = {}) =>
  reported(run.context, () =>
    runRevert({ commit: run.commit, results: RESULT, ...options }, run.context),
  );
const branch = ({ commit }: MainLine) => `aletha/revert-${commit.slice(0, 7)}`;
const reasons = ({ github }: MainLine) =>
  parseAuditLog(github.audit?.get(LOG) ?? "").map(({ action, reason }) => `${action}: ${reason}`);

describe("reverts one change", () => {
  it("by one pull request whose commit K-2 resolves to it, with the minutes in the log", async () => {
    const run = mainLine();
    measured(run, run.commit);
    expect(await revert(run)).toBe(0);
    expect(run.github.writes).toEqual([
      `open #901 from ${branch(run)}`,
      "merge #901 squash",
      "comment on #30",
    ]);
    run.git(run.cwd, "fetch", "-q", "origin");
    const rows = changeRows(readFirstParentLog(run.github.tip, run.cwd), () => null);
    expect(rows.at(-1)).toMatchObject({ kind: "revert", reverts: run.commit, pr: 901 });
    expect(rows.at(-2)).toMatchObject({ commit: run.commit, revertedBy: run.github.tip });
    expect(run.git(run.cwd, "show", "origin/main:src/part-1.ts")).toBe("export const part = 1;");
    expect(run.github.log()).toEqual([
      `revert revert ${run.commit} intended`,
      `revert open-pr ${run.commit} intended`,
      `revert open-pr ${run.commit} done`,
      `revert revert ${run.commit} done`,
    ]);
    const printed = auditText(parseAuditLog(run.github.audit?.get(LOG) ?? ""));
    expect(printed).toContain("done: reverted by #901, 2.0 minutes after the first red result");
  });

  it("waits for the required checks, and counts the time it took", async () => {
    const run = mainLine();
    measured(run, run.commit);
    const wait = run.context.wait;
    const { github } = run;
    github.faults.set("POST pulls", () => {
      github.faults.delete("POST pulls");
      github.add(stubPull(77, { headRef: branch(run), mergeState: "BLOCKED", checks: [] }));
      return { status: 201, json: { number: 77 } };
    });
    run.context.wait = (ms) => {
      if (run.clock.now >= Date.parse("2026-12-22T10:03:00Z")) {
        Object.assign(github.pull(77), { mergeState: "CLEAN", checks: greenChecks() });
      }
      return wait(ms);
    };
    expect(await revert(run)).toBe(0);
    expect(reasons(run).at(-1)).toBe(
      "revert: reverted by #77, 5.2 minutes after the first red result",
    );
  });

  it("records each result on its commit and does nothing on a green one", async () => {
    const run = mainLine();
    measured(run, run.commit, ["pass"]);
    expect(await revert(run)).toBe(0);
    const [status] = run.github.statuses.get(run.commit) ?? [];
    expect(status).toMatchObject({ context: "aletha/main-line", state: "success" });
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
  });

  it("a merge commit against its first parent", async () => {
    const run = mainLine();
    run.git(run.cwd, "switch", "-q", "-c", "side");
    commitFiles(["side work"], { "src/side.ts": "broken\n" }, { ...run, at: run.context.now() });
    run.git(run.cwd, "switch", "-q", "main");
    const message = "Merge pull request #31 from acme/side";
    run.git(run.cwd, "merge", "-q", "--no-ff", "-m", message, "side");
    run.git(run.cwd, "push", "-q", "origin", "main");
    const commit = run.git(run.cwd, "rev-parse", "HEAD");
    run.github.add(stubPull(31, { state: "MERGED", mergeCommit: commit }));
    run.github.statuses.set(run.commit, [{ context: "aletha/main-line", state: "success" }]);
    measured(run, commit);
    expect(await revert(run, { commit })).toBe(0);
    run.git(run.cwd, "fetch", "-q", "origin");
    expect(run.git(run.cwd, "ls-tree", "--name-only", "origin/main", "src/side.ts")).toBe("");
  });

  it("without the words in its subject that would keep the checks from running", async () => {
    const run = mainLine();
    run.github.statuses.set(run.commit, [{ context: "aletha/main-line", state: "success" }]);
    const commit = run.land("Tidy [skip ci] (#31)", { "src/part-2.ts": "broken\n" });
    run.github.add(stubPull(31, { state: "MERGED", mergeCommit: commit }));
    measured(run, commit);
    expect(await revert(run, { commit })).toBe(0);
    expect(run.github.pull(901).title).toBe('Revert "Tidy (skip ci) (#31)"');
  });

  it("in a dry run only in words", async () => {
    const run = mainLine();
    measured(run, run.commit);
    expect(await revert(run, { dryRun: true })).toBe(0);
    expect(run.out).toEqual([`dry run: would revert ${run.commit} (#30)`]);
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
    expect(run.git(run.remote, "branch", "--list", "aletha/*")).toBe("");
  });
});

describe("somebody else on the revert", () => {
  /** The revert's pull request waits; `then` happens during the second look at it. */
  function waiting(then: (run: MainLine) => void, files?: Record<string, string>): MainLine {
    const run = mainLine(files);
    measured(run, run.commit);
    const { github } = run;
    github.faults.set("POST pulls", () => {
      const waits = { mergeState: "BLOCKED", checks: [] };
      github.add(stubPull(77, { headRef: branch(run), ...waits }));
      return { status: 201, json: { number: 77 } };
    });
    const { wait } = run.context;
    let looks = 0;
    run.context.wait = (ms) => {
      looks += 1;
      if (looks === 1) then(run);
      return wait(ms);
    };
    return run;
  }
  function mergedBySomebody({ github, commit }: MainLine): void {
    const pull = github.pull(77);
    github.tip = github.onMerge(pull, "Revert (#77)", `This reverts commit ${commit}.`);
    Object.assign(pull, { state: "MERGED", mergeCommit: github.tip });
  }

  it("merged it while it waited: that is the revert, recorded and handed back", async () => {
    const run = waiting(mergedBySomebody);
    expect(await revert(run)).toBe(0);
    expect(run.github.issues).toEqual([]);
    expect(run.github.log().at(-1)).toBe(`revert revert ${run.commit} done`);
    expect(run.github.comments.get(30)?.[0]).toContain("reverted by #77");
  });

  it("merged it a moment before: GitHub's 405 is looked at again", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("PUT pulls/901/merge", () => {
      const pull = run.github.pull(901);
      run.github.tip = run.github.onMerge(pull, "Revert (#901)", "x");
      Object.assign(pull, { state: "MERGED", mergeCommit: run.github.tip });
      return { status: 405, json: { message: "Pull Request is not mergeable" } };
    });
    expect(await revert(run)).toBe(0);
    expect(run.github.issues).toEqual([]);
  });

  it.each<[string, (run: MainLine) => void, string]>([
    [
      "pulled the kill switch",
      (run) => {
        const paused = { ...factoryRepo.factoryAutomations, paused: true };
        run.land("Pause (#50)", { ".aletha/automations.json": JSON.stringify(paused) });
        Object.assign(run.github.pull(77), { mergeState: "CLEAN", checks: greenChecks() });
      },
      "revert was switched off while",
    ],
    [
      "changed its base",
      ({ github }) => {
        const ready = { mergeState: "CLEAN", checks: greenChecks() };
        Object.assign(github.pull(77), { base: "release", ...ready });
      },
      "someone changed the base of the revert",
    ],
    [
      "closed it",
      ({ github }) => {
        github.pull(77).state = "CLOSED";
      },
      "someone closed the revert",
    ],
  ])("%s: it is not merged, and a person decides", async (_name, then, why) => {
    const run = waiting(then);
    expect(await revert(run)).toBe(1);
    expect(run.github.writes.filter((write) => write.startsWith("merge"))).toEqual([]);
    expect(run.github.issues[0]?.body).toContain(why);
    expect(run.github.issues[0]?.body).toContain("look at the revert #77");
  });
});

describe("decides again before it merges", () => {
  /** A revert that waits once; `then` lands something meanwhile, and the checks turn green. */
  function meanwhile(then: (run: MainLine) => void): MainLine {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("POST pulls", () => {
      const waits = { mergeState: "BLOCKED", checks: [] };
      run.github.add(stubPull(77, { headRef: branch(run), ...waits }));
      return { status: 201, json: { number: 77 } };
    });
    const { wait } = run.context;
    let looks = 0;
    run.context.wait = (ms) => {
      looks += 1;
      if (looks === 1) {
        then(run);
        Object.assign(run.github.pull(77), { mergeState: "CLEAN", checks: greenChecks() });
      }
      return wait(ms);
    };
    return run;
  }
  const policyWith = (more: string) => ({
    ...factoryRepo.factoryPolicy,
    protectedPaths: [...factoryRepo.factoryPolicy.protectedPaths, more],
  });

  it.each<[string, (run: MainLine) => void, string]>([
    [
      "a later change of the same file",
      (run) => {
        run.land("Fix it forward (#32)", { "src/part-1.ts": "fixed\n" });
      },
      "changed the same files later",
    ],
    [
      "a commit that is green again",
      (run) => {
        const fix = run.land("Fix it elsewhere (#32)", { "src/part-3.ts": "fixed\n" });
        run.github.statuses.set(fix, [{ context: "aletha/main-line", state: "success" }]);
      },
      "the main line is green again",
    ],
    [
      "a person's own revert",
      (run) => {
        const message = `Revert it (#33)\n\nThis reverts commit ${run.commit}.`;
        run.land(message, { "src/part-1.ts": "export const part = 1;\n" });
      },
      "it was already reverted by",
    ],
    [
      "a policy that protects the path",
      (run) => {
        const text = JSON.stringify(policyWith("src/part-1.ts"));
        run.land("Protect it (#34)", { ".aletha/policy.json": text });
      },
      "it touches a protected path",
    ],
  ])("not after %s landed while its checks ran", async (_name, then, why) => {
    const run = meanwhile(then);
    expect(await revert(run)).toBe(1);
    expect(run.github.pull(77).state).toBe("OPEN");
    expect(run.github.issues[0]?.body).toContain("while its checks ran: ");
    expect(run.github.issues[0]?.body).toContain(why);
    expect(run.github.issues[0]?.body).toContain("look at the revert #77");
  });

  it("but after an unrelated change it still merges", async () => {
    const run = meanwhile((made) => {
      made.land("Something else (#35)", { "src/part-3.ts": "export const part = 33;\n" });
    });
    expect(await revert(run)).toBe(0);
    expect(run.github.pull(77).state).toBe("MERGED");
  });
});

describe("the runs of one commit", () => {
  const results = (run: MainLine) => run.github.statuses.get(run.commit)?.[0]?.description;

  it("green, then red twice: a flake for a person, not a revert", async () => {
    const run = mainLine();
    measured(run, run.commit, ["pass"]);
    expect(await revert(run)).toBe(0);
    measured(run, run.commit);
    expect(await revert(run)).toBe(1);
    expect(run.git(run.remote, "branch", "--list", "aletha/*")).toBe("");
    expect(run.github.issues[0]?.body).toContain("it failed and passed on the same commit");
    expect(results(run)).toBe("failed and passed on the same commit");
  });

  it("green, then cut off: it stays green and nobody is asked", async () => {
    const run = mainLine();
    measured(run, run.commit, ["pass"]);
    await revert(run);
    measured(run, run.commit, ["unmeasured"]);
    expect(await revert(run)).toBe(0);
    expect([results(run), run.github.issues]).toEqual([
      "the tests and the verified features pass",
      [],
    ]);
  });
});

describe("a run that measured nothing", () => {
  it("reverts nothing on the word of an earlier red one, and leaves that recorded", async () => {
    const run = mainLine();
    run.github.statuses.set(run.commit, [{ context: "aletha/main-line", state: "failure" }]);
    measured(run, run.commit, ["unmeasured"]);
    expect(await revert(run)).toBe(1);
    expect(run.github.log().filter((line) => line.startsWith("revert revert"))).toEqual([]);
    expect(run.github.statuses.get(run.commit)?.[0]?.state).toBe("failure");
    expect(run.github.issues[0]?.body).toContain("the commit was not measured");
  });
});

describe("a later red commit", () => {
  const STEPS = [
    { id: "drive:cart", runs: ["pass"] },
    { id: "drive:search", runs: ["fail", "fail"] },
  ];
  /** A fix for the red change lands and breaks another feature. */
  function fixedForward(run: MainLine): string {
    const commit = run.land("Fix the cart, break the search (#33)", { "src/part-3.ts": "x\n" });
    run.github.add(stubPull(33, { state: "MERGED", mergeCommit: commit }));
    const redSince = "2026-12-22T09:58:00.000Z";
    const result = { schema: 1, run: "local", commit, redSince, steps: STEPS };
    writeFileSync(join(run.cwd, RESULT), JSON.stringify(result));
    return commit;
  }

  it.each<[string, string]>([
    ["before the first one was taken up", "query"],
    ["after its revert went to a person", "PUT pulls/901/merge"],
  ])("%s: nothing is reverted, the issue names it and its step", async (_name, broken) => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set(broken, () => null);
    expect(await revert(run)).toBe(1);
    run.github.faults.clear();
    const before = run.github.writes.length;
    const commit = fixedForward(run);
    expect(await revert(run, { commit })).toBe(1);
    expect(run.github.writes.slice(before)).toEqual([expect.stringMatching(/^edit #90\d$/)]);
    const body = run.github.issues[0]?.body ?? "";
    expect(body).toContain(`The main line needs a person at ${commit}`);
    expect(body).toContain("- `drive:search`");
    expect(body).toContain("the main line was red before this change already");
  });
});

describe("a run that was cut off", () => {
  it("after the merge: the next run of the commit tells the author", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.intercept = (name) => (/^(?:GET|POST) issues/.test(name) ? null : undefined);
    expect(await revert(run)).toBe(1);
    expect(run.github.comments.size).toBe(0);
    run.github.intercept = () => undefined;
    expect(await revert(run)).toBe(0);
    expect(await revert(run)).toBe(0);
    expect(run.github.comments.get(30)).toHaveLength(1);
    expect(run.github.comments.get(30)?.[0]).toContain("reverted by #901");
  });

  it("after the push, with a flake of the commit in the issue: the branch is named once", async () => {
    const run = mainLine();
    const next = (id: string) => {
      run.context.env.GITHUB_RUN_ID = id;
      return revert(run);
    };
    // Another red commit's entry names this one as a candidate, but no branch.
    const later = run.land("Later (#31)", { "src/part-2.ts": "export const part = 22;\n" });
    measured(run, later);
    expect(await revert(run, { commit: later })).toBe(1);
    expect(run.github.issues[0]?.body).toContain(run.commit);
    run.github.statuses.delete(later);
    measured(run, run.commit);
    run.github.intercept = (name) => (/^(?:POST pulls|PATCH issues)/.test(name) ? null : undefined);
    expect(await next("4711")).toBe(1);
    expect(run.github.issues[0]?.body).not.toContain(branch(run));
    run.github.intercept = () => undefined;
    expect(await next("4712")).toBe(1);
    const told = run.github.issues[0]?.body;
    expect(told).toContain(branch(run));
    expect(await next("4713")).toBe(1);
    expect(run.github.issues[0]?.body).toBe(told);
  });
});

describe("hands over", () => {
  /** Runs the revert, which must end with exit 1, one issue and no merge; the issue's text. */
  async function handedOver(run: MainLine, options: Partial<RevertOptions> = {}): Promise<string> {
    expect(await revert(run, options)).toBe(1);
    expect(run.github.writes.filter((write) => write.startsWith("merge"))).toEqual([]);
    expect(run.github.issues.map(({ labels }) => labels)).toEqual([["main-red"]]);
    return run.github.issues[0]?.body ?? "";
  }

  it("a conflict git finds although no later change touched the same path", async () => {
    const run = mainLine();
    // This change deletes a file; a later one puts a folder where the file was.
    run.git(run.cwd, "rm", "-q", "src/part-2.ts");
    const commit = run.land("Drop a part (#31)", {});
    run.land("Split it (#32)", { "src/part-2.ts/index.ts": "export {};\n" });
    run.github.add(stubPull(31, { state: "MERGED", mergeCommit: commit }));
    run.github.statuses.set(run.commit, [{ context: "aletha/main-line", state: "success" }]);
    measured(run, commit);
    const body = await handedOver(run, { commit });
    expect(body).toContain("- the revert does not apply cleanly");
    expect(body).toContain("revert the change that caused it with a pull request");
    expect(run.github.log().at(1)).toBe(`revert revert ${commit} failed`);
  });

  it("a change whose files a later one changed again", async () => {
    const run = mainLine();
    const later = run.land("Patch it (#31)", { "src/part-1.ts": "patched\n" });
    measured(run, run.commit);
    expect(await handedOver(run)).toContain(`${later.slice(0, 7)} changed the same files later`);
  });

  it("a revert whose required check is red, with its pull request left open", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("POST pulls", () => {
      const [first, ...rest] = greenChecks();
      const red = [{ ...first, name: "aletha/guardrails", conclusion: "FAILURE" }, ...rest];
      run.github.add(stubPull(77, { headRef: branch(run), checks: red }));
      return { status: 201, json: { number: 77 } };
    });
    const body = await handedOver(run);
    expect(body).toContain("- a required check of the revert is red");
    expect(body).toContain("look at the revert #77");
    expect(run.github.pull(77).state).toBe("OPEN");
    expect(run.github.log().at(3)).toBe(`revert revert ${run.commit} failed`);
  });

  it.each<[string, Partial<Parameters<typeof stubPull>[1]>, string]>([
    ["checks that never come", { mergeState: "BLOCKED", checks: [] }, "were not met within 10"],
    ["a branch that requires none", { checks: [] }, "no required check judged the revert within"],
    ["a reviewer who objects", { reviews: ["CHANGES_REQUESTED"] }, "a reviewer objects"],
  ])("%s", async (_name, change, why) => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("POST pulls", () => {
      run.github.add(stubPull(77, { headRef: branch(run), ...change }));
      return { status: 201, json: { number: 77 } };
    });
    expect(await handedOver(run)).toContain(why);
    expect(run.clock.now).toBeLessThanOrEqual(Date.parse("2026-12-22T10:08:10Z"));
  });

  it("a missing permission: to merge, to open the pull request, to push", async () => {
    const refusal = { status: 403, json: { message: "Resource not accessible by integration" } };
    const merging = mainLine();
    measured(merging, merging.commit);
    merging.github.faults.set("PUT pulls/901/merge", () => refusal);
    expect(await handedOver(merging)).toContain("GitHub refused to merge the revert with 403");

    const opening = mainLine();
    measured(opening, opening.commit);
    opening.github.faults.set("POST pulls", () => refusal);
    expect(await handedOver(opening)).toContain("GitHub refused to open the revert's pull request");

    const pushing = mainLine();
    measured(pushing, pushing.commit);
    pushing.git(pushing.cwd, "push", "-q", "origin", `main:refs/heads/${branch(pushing)}`);
    expect(await handedOver(pushing)).toContain(`the branch ${branch(pushing)} is there already`);
    expect(pushing.git(pushing.remote, "rev-parse", branch(pushing))).toBe(pushing.commit);
  });

  it("a token that starts no checks: the pull request is open, a person approves its workflows", async () => {
    const run = mainLine();
    measured(run, run.commit);
    expect(await handedOver(run, { workflowToken: true })).toContain("look at the revert #901");
    expect(run.github.writes[0]).toBe(`open #901 from ${branch(run)}`);
    expect(run.clock.now).toBe(Date.parse("2026-12-22T10:00:00Z"));
  });

  it("a second call for the same commit: nothing is opened, and it says where to look", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("PUT pulls/901/merge", () => ({ status: 405, json: { message: "no" } }));
    await handedOver(run);
    const before = [...run.github.writes];
    expect(await revert(run)).toBe(1);
    expect(run.github.writes).toEqual(before);
    expect(run.err.at(-2)).toContain(`look for the pull request from ${branch(run)} and merge`);
    // Whoever closed the issue too early, or a run that was cut off: the next one opens it again.
    run.github.issues.splice(0);
    expect(await revert(run)).toBe(1);
    expect(run.github.issues.map(({ labels }) => labels)).toEqual([["main-red"]]);
  });

  it("a migration, a flake and a run without a result file, before anything is pushed", async () => {
    const migration = mainLine({ "db/migrations/7.sql": "drop table carts;\n" });
    measured(migration, migration.commit);
    expect(await handedOver(migration)).toContain("it touches migrations");

    const flaky = mainLine();
    measured(flaky, flaky.commit, ["fail", "pass"]);
    expect(await handedOver(flaky)).toContain("a flake is no reason to revert");

    const cut = mainLine();
    expect(await handedOver(cut)).toContain("the commit was not measured");
    for (const run of [migration, flaky, cut]) {
      expect(run.git(run.remote, "branch", "--list", "aletha/*")).toBe("");
    }
    expect(flaky.github.statuses.get(flaky.commit)?.[0]?.state).toBe("error");
    expect(cut.github.statuses.get(cut.commit)?.[0]?.state).toBe("error");
  });

  it("two merges between green and red: both are named", async () => {
    const run = mainLine();
    const commit = run.land("Also (#31)", { "src/part-2.ts": "broken\n" });
    measured(run, commit);
    const body = await handedOver(run, { commit });
    expect(body).toContain(`- #30 ${run.commit}\n- #31 ${commit}\n`);
  });

  it("a main line that is still red after the revert, at the revert and at a later merge", async () => {
    const run = mainLine();
    measured(run, run.commit);
    expect(await revert(run)).toBe(0);
    const reverted = run.github.tip;
    run.git(run.cwd, "pull", "-q", "--ff-only", "origin", "main");
    const later = run.land("Later (#40)", { "src/other.ts": "export {};\n" });
    for (const commit of [reverted, later]) {
      run.github.issues.splice(0);
      measured(run, commit);
      expect(await revert(run, { commit })).toBe(1);
      expect(run.github.issues[0]?.body).toContain("the main line is still red after");
    }
  });

  it("the change after a flake: either can be the cause", async () => {
    const run = mainLine();
    measured(run, run.commit, ["fail", "pass"]);
    expect(await revert(run)).toBe(1);
    const commit = run.land("Innocent (#31)", { "src/part-2.ts": "export const part = 22;\n" });
    run.github.add(stubPull(31, { state: "MERGED", mergeCommit: commit }));
    measured(run, commit);
    expect(await handedOver(run, { commit })).toContain(`- #30 ${run.commit}\n- #31 ${commit}\n`);
  });

  it("the next event without losing the one before: the open revert stays in the issue", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("PUT pulls/901/merge", () => ({ status: 405, json: { message: "no" } }));
    expect(await handedOver(run)).toContain("look at the revert #901");
    const later = run.land("Other (#31)", { "src/part-2.ts": "export const part = 22;\n" });
    measured(run, later, ["unmeasured"]);
    const body = await handedOver(run, { commit: later });
    expect(body).toContain("look at the revert #901");
    expect(body).toContain(`- #30 ${run.commit}`);
    expect(body).toContain(`The main line needs a person at ${later}`);
  });

  it("a subject that names a pull request the change did not come from", async () => {
    const run = mainLine();
    run.github.statuses.set(run.commit, [{ context: "aletha/main-line", state: "success" }]);
    const commit = run.land("Tidy up (#5)", { "src/part-2.ts": "broken\n" });
    run.github.add(stubPull(5, { state: "MERGED", mergeCommit: "e".repeat(40) }));
    measured(run, commit);
    expect(await handedOver(run, { commit })).toContain("its subject names #5, which was not");
    expect(run.github.comments.size).toBe(0);
  });

  it("a merge nobody knows about, without an outcome in the log", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set("PUT pulls/901/merge", () => null);
    expect(await handedOver(run)).toContain("whether the revert was merged is not known");
    expect(run.github.log().filter((line) => line.includes("revert revert"))).toEqual([
      `revert revert ${run.commit} intended`,
    ]);
  });

  it("only by the default branch's own rules: off there is off, whatever is checked out", async () => {
    const run = mainLine();
    const on = run.git(run.cwd, "rev-parse", "HEAD");
    const off = JSON.stringify({ schema: 1, automations: {} });
    run.land("Switch it off (#41)", { ".aletha/automations.json": off });
    run.git(run.cwd, "checkout", "-q", on);
    measured(run, run.commit);
    expect(await revert(run)).toBe(0);
    expect(run.github.writes).toEqual([]);
    expect(run.out).toEqual(["revert is not on at the default branch: nothing was done"]);
  });
});

describe("back to the author", () => {
  it("goes one comment on the original pull request, with the failing check and its ticket", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.context.env.GITHUB_RUN_ID = "4711";
    await revert(run);
    const [text, ...more] = run.github.comments.get(30) ?? [];
    expect(more).toEqual([]);
    expect(text).toContain("@agent-of-acme this change was reverted by #901");
    expect(text).toContain("- `drive:cart`");
    expect(text).toContain("Log: https://github.com/acme/shop/actions/runs/4711");
    expect(text).toContain("add a proof that fails without the fix");
    expect(text).toContain("The work is open again: #12.");
  });

  it("never twice", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.comments.set(30, [`<!-- aletha:reverted ${run.commit} -->\nearlier`]);
    await revert(run);
    expect(run.github.comments.get(30)).toHaveLength(1);
  });
});
