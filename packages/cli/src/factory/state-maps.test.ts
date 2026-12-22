import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkStateMap, readFeatureMapStates } from "@aletha/core";
import type { StateMap, StateTransition } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryMainLine, factoryRepo, factoryScene, githubStub } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runMerge } from "./merge.ts";
import { runRevert } from "./revert.ts";
import { runWatch } from "./watch.ts";

// The state machines of the feature maps `factory-merge`, `factory-watch` and `factory-revert`
// against the commands: `aletha map states` checks their rules, this that the code does the same.
const MAPS = resolve(import.meta.dirname, "../../../../.agents/skills/verify-aletha/features");
const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { RESULT, mainLine, measured } = factoryMainLine;
const { stubPull } = githubStub;

afterEach(removeScenes);

function modelOf(name: string): StateMap {
  const { model, findings } = readFeatureMapStates(
    readFileSync(join(MAPS, `factory-${name}.md`), "utf8"),
  );
  expect(findings).toEqual([]);
  if (model === null) throw new Error(`no states in factory-${name}`);
  expect(checkStateMap(model)).toMatchObject({ unreachable: [], violations: [] });
  return model;
}

/** The events on a way from the initial state to each state. */
function ways({ initial, transitions }: StateMap): Map<string, readonly string[]> {
  const found = new Map<string, readonly string[]>([[initial, []]]);
  for (const [state, way] of found) {
    for (const { event, to } of transitions.filter(({ from }) => from === state)) {
      if (!found.has(to)) found.set(to, [...way, event]);
    }
  }
  return found;
}

const DEMOTION = { title: "x", labels: ["aletha-demotion"], bot: true, association: "NONE" };

describe("merge", () => {
  const LOG = "audit/2026-12.jsonl";

  it("merges a qualifying pull request only in the states the map says", async () => {
    const model = modelOf("merge");
    const real: Pick<StateTransition, "from" | "outcome">[] = [];
    for (const from of model.states) {
      const paused = { ...factoryRepo.factoryAutomations, paused: from.includes("paused") };
      const run = scene({ automations: paused });
      const { github, context } = run;
      if (from.includes("demoted")) {
        github.issues.push({ number: 41, body: "<!-- aletha:demotion off -->\n", ...DEMOTION });
      }
      if (from.includes("log-broken")) github.audit?.set(LOG, "garbage\n");
      github.add(stubPull(7));
      await reported(context, () => runMerge({ github: SNAPSHOT }, context));
      real.push({ from, outcome: github.pull(7).state === "MERGED" ? "merge" : "wait" });
    }
    const said = model.transitions.filter(({ event }) => event === "pull");
    expect(said.map(({ from, outcome }) => ({ from, outcome }))).toEqual(real);
  });
});

describe("watch", () => {
  type Issues = ReturnType<typeof scene>["github"]["issues"];
  const OPTIONS = {
    demoted: { reverted: 2 },
    good: {},
    unjudged: { snapshot: null },
    "person-closes": {},
  };

  /** One event with the issues the ones before left; what the watch did. */
  async function step(event: string, issues: Issues): Promise<string> {
    if (event === "person-closes") {
      return issues.splice(0).length > 0 ? "merges-again" : "no-issue";
    }
    const { github, context } = scene(OPTIONS[event as keyof typeof OPTIONS]);
    github.add(stubPull(9, { armed: true, mergeState: "BLOCKED" }));
    github.issues.push(...issues);
    const code = await reported(context, () => runWatch({ github: SNAPSHOT }, context));
    const { writes } = github;
    issues.splice(0, issues.length, ...github.issues);
    if (code === 1) return "red-run";
    if (writes.some((write) => /^(?:issue|edit)/.test(write)) && event === "demoted") {
      return "disarm-and-tell";
    }
    if (writes.some((write) => write.startsWith("comment"))) return "say-it-is-gone";
    return event === "demoted" ? "same-issue" : "nothing";
  }
  const stateOf = (issues: Issues) =>
    issues[0] === undefined
      ? "quiet"
      : issues[0].body.includes("recovered -->")
        ? "recovered"
        : "off";

  it("agrees on every edge", async () => {
    const model = modelOf("watch");
    const before = ways(model);
    for (const transition of model.transitions) {
      const issues: Issues = [];
      for (const event of before.get(transition.from) ?? []) await step(event, issues);
      expect(stateOf(issues)).toBe(transition.from);
      const outcome = await step(transition.event, issues);
      expect({ ...transition, to: stateOf(issues), outcome }).toEqual(transition);
    }
  });
});

describe("revert", () => {
  type Run = ReturnType<typeof mainLine>;
  const go = (run: Run) => {
    const options = { commit: run.commit, results: RESULT };
    return reported(run.context, () => runRevert(options, run.context));
  };
  /** The call that takes a revert out of each state, broken for good. */
  const CALLS: Readonly<Record<string, RegExp>> = {
    claimed: /^POST pulls$/,
    pushed: /^POST pulls$/,
    open: /^PUT pulls\/901\/merge$/,
    merged: /^POST issues\/30\/comments$/,
    telling: /^POST (?:pulls|issues)$/,
  };

  function started(from: string): Run {
    const run = mainLine();
    measured(run, run.commit);
    if (from === "claimed") {
      // Only pushing leads on from the claim, and that is git's.
      run.git(run.cwd, "push", "-q", "origin", `main:aletha/revert-${run.commit.slice(0, 7)}`);
    }
    const breaks = CALLS[from];
    run.github.intercept = (name) => (breaks?.test(name) === true ? null : undefined);
    return run;
  }
  const merged = ({ github }: Run) => github.writes.some((write) => write.startsWith("merge"));
  /** Where a run that ended stands. */
  function stateOf(run: Run): string {
    const told = run.github.issues.some(({ body }) => body.includes(run.commit));
    if (told) return "person-told";
    return merged(run) && run.github.comments.has(30) ? "reverted-and-told" : "red-run";
  }

  it("ends reverted and told, with an issue that names the change, or as a red run", async () => {
    const { transitions } = modelOf("revert");
    const next = (from: string, event: string) => {
      const found = transitions.find((one) => one.from === from && one.event === event);
      if (found === undefined) throw new Error(`no transition ${from} ${event}`);
      return found.to;
    };
    for (const from of ["idle", ...Object.keys(CALLS)]) {
      const run = started(from);
      const code = await go(run);
      // The broken call, then everything works; without one everything works from the start.
      let state = from === "idle" ? next("idle", "red") : next(from, "fails");
      while (next(state, "works") !== state) state = next(state, "works");
      expect([from, stateOf(run)]).toEqual([from, state]);
      expect(code).toBe(state === "reverted-and-told" ? 0 : 1);
      expect([from, merged(run)]).toEqual([from, from === "idle" || from === "merged"]);
    }
  });

  it("claims nothing for a flake or an unmeasured commit, and nothing twice", async () => {
    modelOf("revert");
    for (const runs of [["fail", "pass"], ["unmeasured"]]) {
      const run = mainLine();
      measured(run, run.commit, runs);
      expect(await go(run)).toBe(1);
      expect(stateOf(run)).toBe("person-told");
      expect(run.github.log().filter((line) => line.startsWith("revert revert"))).toEqual([]);
    }
    const run = started("open");
    for (let calls = 0; calls < 3; calls += 1) expect(await go(run)).toBe(1);
    expect(run.github.writes.filter((write) => write.startsWith("open"))).toHaveLength(1);
    expect(run.github.issues[0]?.body.split("<!-- aletha:entry -->")).toHaveLength(2);
  });
});
