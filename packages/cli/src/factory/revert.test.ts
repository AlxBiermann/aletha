import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditText, changeRows, parseAuditLog } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { readFirstParentLog } from "../metrics/index.ts";
import { factoryRepo, factoryScene, githubStub, initScratchGit } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runRevert } from "./revert.ts";
import type { RevertOptions } from "./revert.ts";

const { removeScenes, scene, tempDir } = factoryScene;
const { commitFiles, gitAtTime } = factoryRepo;
const { greenChecks, stubPull } = githubStub;
afterEach(removeScenes);

const RESULT = "result.json";
const LOG = "audit/2026-12.jsonl";

type Scene = ReturnType<typeof scene>;

/** A scene with a bare remote; `land` merges one more change, as pull request #30, on both. */
function mainLine(files: Record<string, string> = { "src/part-1.ts": "broken\n" }) {
  const run = scene({ changes: 3, snapshot: null });
  const remote = tempDir();
  const git = (cwd: string, ...args: string[]) =>
    gitAtTime(args, { cwd, env: run.env, at: run.context.now() });
  initScratchGit({ cwd: remote, env: run.env, bare: true, quiet: true, branch: "main" });
  git(run.cwd, "remote", "add", "origin", remote);
  const green = run.github.tip;
  run.github.statuses.set(green, [{ context: "aletha/main-line", state: "success" }]);
  const land = (subject: string, change: Record<string, string>) => {
    const commit = commitFiles([subject], change, { ...run, at: run.context.now() });
    git(run.cwd, "push", "-q", "origin", "main");
    run.github.tip = commit;
    return commit;
  };
  const commit = land("Break the shop (#30)", files);
  run.github.add(stubPull(30, { state: "MERGED", mergeCommit: commit, issues: [12] }));
  // GitHub's squash: the branch's tree as one commit on the main line, in the caller's words.
  run.github.onMerge = (pull, title, message) => {
    const work = tempDir();
    git(work, "clone", "-q", remote, ".");
    git(work, "merge", "-q", "--squash", `origin/${pull.headRef}`);
    git(work, "commit", "-q", "-m", title, "-m", message);
    git(work, "push", "-q", "origin", "main");
    return git(work, "rev-parse", "HEAD");
  };
  // The stub learns the head from the remote, as GitHub does.
  const { fetch } = run.context;
  run.context.fetch = (url, init) => {
    for (const pull of run.github.pulls.values()) {
      if (pull.state !== "OPEN" || !pull.headRef.startsWith("aletha/")) continue;
      pull.head = git(remote, "rev-parse", `refs/heads/${pull.headRef}`);
    }
    return fetch(url, init);
  };
  return { ...run, git, remote, green, commit, land };
}
type MainLine = ReturnType<typeof mainLine>;

function measured(run: Scene, commit: string, runs = ["fail", "fail"], redSince = "09:58:00.000") {
  const steps = [{ id: "drive:cart", runs }];
  const since = runs[0] === "fail" ? `2026-12-22T${redSince}Z` : null;
  const result = { schema: 1, run: "local", commit, redSince: since, steps };
  writeFileSync(join(run.cwd, RESULT), JSON.stringify(result));
}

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
    expect(status).toEqual({ context: "aletha/main-line", state: "success" });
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

  it("in a dry run only in words", async () => {
    const run = mainLine();
    measured(run, run.commit);
    expect(await revert(run, { dryRun: true })).toBe(0);
    expect(run.out).toEqual([`dry run: would revert ${run.commit} (#30)`]);
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
    expect(run.git(run.remote, "branch", "--list", "aletha/*")).toBe("");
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
    expect(run.err.at(-1)).toBe(
      `a person looks at the pull request from ${branch(run)} and merges or closes it`,
    );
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
    expect(flaky.github.statuses.get(flaky.commit)?.[0]?.state).toBe("success");
    expect(cut.github.statuses.get(cut.commit)?.[0]?.state).toBe("error");
  });

  it("two merges between green and red: both are named", async () => {
    const run = mainLine();
    const commit = run.land("Also (#31)", { "src/part-2.ts": "broken\n" });
    measured(run, commit);
    const body = await handedOver(run, { commit });
    expect(body).toContain(`- #30 ${run.commit}\n- #31 ${commit}\n`);
  });

  it("nothing while the audit log cannot be written", async () => {
    const run = mainLine();
    measured(run, run.commit);
    run.github.faults.set(`PUT contents/${LOG}`, () => ({ status: 403, json: { message: "no" } }));
    expect(await revert(run)).toBe(1);
    expect(run.github.writes).toEqual([]);
    expect(run.git(run.remote, "branch", "--list", "aletha/*")).toBe("");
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
