import { readFileSync } from "node:fs";
import { join } from "node:path";
import { levelAllowsMerge, parsePolicy } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryRepo, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { readLevel } from "./judged-level.ts";
import { runMerge } from "./merge.ts";
import { runWatch } from "./watch.ts";
import type { WatchOptions } from "./watch.ts";

const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { factoryPolicy } = factoryRepo;
const { stubPull } = githubStub;

afterEach(removeScenes);

type Scene = ReturnType<typeof scene>;

const watch = ({ context }: Scene, options: Partial<WatchOptions> = {}) =>
  reported(context, () => runWatch({ github: SNAPSHOT, ...options }, context));

const armed = { armed: true, mergeState: "BLOCKED" };
/** 27 rows: 25 changes, two of them reverted. */
const DEMOTED = { reverted: 2 };

describe("demotes", () => {
  it("disarms every armed pull request, then opens one issue that names the reverted commits", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed), stubPull(8), stubPull(9, armed));
    expect(await watch(run)).toBe(0);
    expect(run.github.writes).toEqual(["disarm #7", "disarm #9", "issue #901 aletha-demotion"]);
    expect(run.github.log()).toEqual([
      "watch disarm #7 done",
      "watch disarm #9 done",
      "watch notify #901 done",
    ]);
    const body = run.github.issues[0]?.body ?? "";
    expect(body).toContain("Auto-merge is off: the demotion rule holds.");
    expect(body).toContain("- `revert_rate` is 0.0800");
    expect(body).toContain("the rule holds at > 0.02");
    for (const commit of run.commits.slice(-2)) expect(body).toContain(commit.slice(0, 7));
    expect(body.match(/, reverted by /g)).toHaveLength(2);
    expect(body).not.toContain(run.commits[0]?.slice(0, 7));
  });

  it("names the flaky runs when the flake rate is the cause", async () => {
    const run = scene({ snapshot: { flaky: 2 } });
    expect(await watch(run)).toBe(0);
    const body = run.github.issues[0]?.body ?? "";
    expect(body).toContain("- `flake_rate` is 0.0476");
    expect(body).toContain("- [run 1](https://github.com/acme/shop/actions/runs/1), attempt 2");
    expect(body).toContain("- [run 2](https://github.com/acme/shop/actions/runs/2), attempt 2");
  });

  it("when level 3 falls out of force without a demotion, too", async () => {
    const level = { confirmed: 3, confirmedBy: "acme-lead", confirmedAt: "2026-12-01" };
    const { mode, method } = { mode: "poll", method: "squash" };
    const policy = { ...factoryPolicy, level, autoMerge: { enabled: true, mode, method } };
    const run = scene({ policy });
    run.github.add(stubPull(7, armed));
    expect(await watch(run)).toBe(0);
    expect(run.github.pull(7).armed).toBe(false);
    expect(run.github.issues[0]?.body).toContain("level 3 is not in force");
  });

  it("disarms the others when GitHub refuses one, and exits 1", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed), stubPull(9, armed));
    let first = true;
    run.github.faults.set("disable", () => {
      run.github.faults.delete("disable");
      if (!first) return null;
      first = false;
      const refusal = { type: "UNPROCESSABLE", message: "Can't disable auto-merge" };
      return { status: 200, json: { errors: [refusal] } };
    });
    expect(await watch(run)).toBe(1);
    expect(run.github.writes).toEqual(["disarm #9", "issue #901 aletha-demotion"]);
    expect(run.github.issues[0]?.body).toContain("GitHub did not disarm #7, which can still merge");
    expect(run.github.issues[0]?.body).not.toContain("Every armed");
    expect(run.github.log().slice(0, 2)).toEqual([
      "watch disarm #7 failed",
      "watch disarm #9 done",
    ]);
  });

  it("switches nothing on: the policy stays, and closing the issue is a person's", async () => {
    const run = scene(DEMOTED);
    const file = join(run.cwd, ".aletha/policy.json");
    const before = readFileSync(file, "utf8");
    await watch(run);
    expect(readFileSync(file, "utf8")).toBe(before);
    // The numbers are good again: the same repository, judged long after the reverts.
    const good = scene();
    good.github.issues.push(...run.github.issues);
    good.github.add(stubPull(7));
    expect(await watch(good)).toBe(0);
    expect(await watch(good)).toBe(0);
    expect(good.github.writes).toEqual(["edit #901", "comment on #901"]);
    expect(good.github.comments.get(901)?.[0]).toContain("Proposal:");
    await reported(good.context, () => runMerge({ github: SNAPSHOT }, good.context));
    expect(good.out.at(-1)).toContain("switched off until a person closes #901");
  });
});

describe("refuses", () => {
  it("a checkout that is not on the default branch: its rules are nobody's", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed));
    run.github.tip = "f".repeat(40);
    expect(await watch(run)).toBe(1);
    expect(run.err).toEqual(["factory watch: the checkout is not on the default branch"]);
    expect(run.github.writes).toEqual([]);
  });
});

describe("while GitHub does not say where the checkout stands", () => {
  it("still switches off, which only stops something, and exits 1", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed));
    run.github.faults.set("GET ", () => null);
    expect(await watch(run)).toBe(1);
    expect(run.github.writes).toEqual(["disarm #7", "issue #901 aletha-demotion"]);
  });

  it("does not take a switch-off back", async () => {
    const run = scene();
    const body = "<!-- aletha:demotion off -->\nx\n";
    const issue = { number: 41, title: "x", labels: ["aletha-demotion"], body };
    run.github.issues.push({ ...issue, bot: true, association: "NONE" });
    run.github.faults.set("GET ", () => null);
    expect(await watch(run)).toBe(1);
    expect(run.github.writes).toEqual([]);
  });
});

describe("while its issue is open", () => {
  const issue = { number: 41, title: "x", labels: ["aletha-demotion"] };
  const open = (body: string) => ({ ...issue, body, bot: true, association: "NONE" });

  it.each<[string, Parameters<typeof scene>[0], number]>([
    ["good numbers", {}, 0],
    ["no snapshot", { snapshot: null }, 1],
    [
      "auto-merge off in the policy",
      {
        policy: { ...factoryPolicy, autoMerge: { enabled: false, mode: "poll", method: "squash" } },
      },
      0,
    ],
  ])("disarms what somebody armed since, in every run: %s", async (_name, options, code) => {
    const run = scene(options);
    run.github.issues.push(open("<!-- aletha:demotion off -->\nx\n"));
    for (const number of [7, 9]) {
      run.github.add(stubPull(number, armed));
      expect(await watch(run)).toBe(code);
      expect(run.github.pull(number).armed).toBe(false);
    }
  });

  it("says that the cause is gone also in a body somebody edited in the browser", async () => {
    const run = scene();
    run.github.issues.push(open("<!-- aletha:demotion off -->\r\nmy note\r\n"));
    expect(await watch(run)).toBe(0);
    expect(run.github.comments.get(41)).toHaveLength(1);
    expect(run.github.issues[0]?.body).toContain("my note");
  });
});

describe("stays quiet", () => {
  it("after it said that the cause is gone, also when only half of that arrived", async () => {
    for (const call of ["PATCH issues/41", "POST issues/41/comments"]) {
      const run = scene();
      const body = "<!-- aletha:demotion off -->\nx\n";
      const issue = { number: 41, title: "x", labels: ["aletha-demotion"], body };
      run.github.issues.push({ ...issue, bot: true, association: "NONE" });
      run.github.faults.set(call, () => null);
      expect(await watch(run)).toBe(1);
      run.github.faults.clear();
      expect(await watch(run)).toBe(0);
      expect(await watch(run)).toBe(0);
      expect(run.github.comments.get(41) ?? []).toHaveLength(call.startsWith("PATCH") ? 1 : 0);
      expect(run.github.issues[0]?.body).toContain("The cause is gone");
    }
  });

  it.each<[string, Parameters<typeof scene>[0]]>([
    ["a sample below the minimum", { changes: 5, reverted: 2 }],
    ["a flake rate the snapshot does not cover", { snapshot: { flaky: 9, days: 10 } }],
    ["the watch switched off", { ...DEMOTED, automations: { schema: 1, automations: {} } }],
  ])("%s", async (_name, options) => {
    const run = scene(options);
    run.github.add(stubPull(7, armed));
    expect(await watch(run)).toBe(0);
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
  });

  it("on a second run that finds the same", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed));
    await watch(run);
    const { writes } = run.github;
    const before = [writes.length, run.github.log().length];
    expect(await watch(run)).toBe(0);
    expect([writes.length, run.github.log().length]).toEqual(before);
    expect(run.github.issues).toHaveLength(1);
  });

  it("in a dry run, which says what it would do", async () => {
    const run = scene(DEMOTED);
    run.github.add(stubPull(7, armed));
    expect(await watch(run, { dryRun: true })).toBe(0);
    expect([run.github.writes, run.github.log()]).toEqual([[], []]);
    expect(run.out).toContain("disarm #7: dry run");
  });

  it("but not silent when it could not judge: exit 1, and why", async () => {
    const run = scene({ snapshot: { hoursOld: 80 } });
    expect(await watch(run)).toBe(1);
    expect(run.err[0]).toContain("the level was not judged: the snapshot was fetched");
  });
});

describe("agrees with the merge decision", () => {
  const override = (until: string) => [
    {
      rule: "level:3",
      grantedBy: "acme-lead",
      grantedAt: "2026-12-15",
      until,
      reason: "Fixture.",
      see: "docs/levels.md",
    },
  ];
  const without = { ...factoryPolicy.autoMerge, override: undefined };
  const byLevel = (until: string) => ({
    ...factoryPolicy,
    autoMerge: without,
    overrides: override(until),
  });

  it.each<[string, Parameters<typeof scene>[0], boolean]>([
    ["an owner's override, good numbers", {}, true],
    ["an owner's override, a small sample", { changes: 5, reverted: 1 }, true],
    ["an owner's override, a high revert rate", { reverted: 2 }, false],
    ["an owner's override, a high flake rate", { snapshot: { flaky: 3 } }, false],
    ["level 3 by an override until today", { policy: byLevel("2026-12-22") }, true],
    ["level 3 by an override until yesterday", { policy: byLevel("2026-12-21") }, false],
    [
      "level 3 by an override, a high revert rate",
      { policy: byLevel("2026-12-22"), reverted: 2 },
      false,
    ],
  ])("%s", async (_name, options, merges) => {
    const run = scene(options);
    run.github.add(stubPull(7), stubPull(9, armed));
    const read = readLevel(SNAPSHOT, "acme/shop", run.context);
    const policy = parsePolicy(
      JSON.parse(readFileSync(join(run.cwd, ".aletha/policy.json"), "utf8")),
    );
    expect(levelAllowsMerge(policy, read.level, "2026-12-22").allowed).toBe(merges);
    await reported(run.context, () => runMerge({ github: SNAPSHOT, dryRun: true }, run.context));
    expect(run.out.some((line) => line.startsWith("merge #7"))).toBe(merges);
    await watch(run);
    expect(run.github.pull(9).armed).toBe(merges);
    expect(run.github.issues).toHaveLength(merges ? 0 : 1);
  });
});
