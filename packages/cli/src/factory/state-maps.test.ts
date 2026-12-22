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
// against the commands: `aletha map states` checks their rules, this replays every edge. State and
// outcome are read from what the commands left on the stub and said, never from the map.
const MAPS = resolve(import.meta.dirname, "../../../../.agents/skills/verify-aletha/features");
const { SNAPSHOT, removeScenes, scene } = factoryScene;
const { RESULT, mainLine, measured } = factoryMainLine;
const { stubPull } = githubStub;

afterEach(removeScenes);

function modelOf(name: string): StateMap {
  const text = readFileSync(join(MAPS, `factory-${name}.md`), "utf8");
  const { model, findings } = readFeatureMapStates(text);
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

const edgesOf = ({ transitions }: StateMap, state: string) =>
  transitions.filter(({ from }) => from === state);

/** The commands with what they work on: `step` gives one event to them and says what they did. */
interface World {
  readonly state: () => Promise<string>;
  readonly step: (event: string) => Promise<string>;
}

/** Every edge of `model` out of `state` as the code goes it, each in a world of its own. */
async function replayed(
  model: StateMap,
  state: string,
  make: () => World,
): Promise<StateTransition[]> {
  const before = ways(model);
  const real: StateTransition[] = [];
  for (const { from, event } of edgesOf(model, state)) {
    const world = make();
    for (const earlier of before.get(from) ?? []) await world.step(earlier);
    const start = await world.state();
    const outcome = await world.step(event);
    real.push({ from: start, event, to: await world.state(), outcome });
  }
  return real;
}

const DEMOTION = {
  number: 41,
  title: "x",
  body: "<!-- aletha:demotion off -->\nx\n",
  labels: ["aletha-demotion"],
  bot: true,
  association: "NONE",
};

describe("merge", () => {
  const LOG = "audit/2026-12.jsonl";
  const REVERT = "aletha/revert-1234567";

  function world(): World {
    const run = scene();
    const { github, context } = run;
    const go = (dryRun?: true) =>
      reported(context, () => runMerge({ github: SNAPSHOT, dryRun }, context));
    let next = 10;
    const setPaused = (paused: boolean) => {
      const text = JSON.stringify({ ...factoryRepo.factoryAutomations, paused });
      const place = { ...run, at: context.now() };
      const files = { ".aletha/automations.json": text, "src/last.ts": `${String((next += 1))}\n` };
      github.tip = factoryRepo.commitFiles(["switch"], files, place);
    };
    const pull = async (change: object) => {
      next += 1;
      github.pulls.clear();
      github.add(stubPull(next, change));
      await go();
      const { state, mergeCommit } = github.pull(next);
      if (state !== "MERGED") return "wait";
      // The next run starts from a checkout of the new tip.
      expect(mergeCommit).toBe(github.tip);
      github.tip = factoryRepo.gitAtTime(["rev-parse", "HEAD"], { ...run, at: context.now() });
      return "merge";
    };
    const EVENTS: Record<string, () => Promise<string> | string> = {
      pull: () => pull({}),
      "factory-revert": () => pull({ headRef: REVERT }),
      "pull-without-a-log": async () => {
        const log = github.audit?.get(LOG) ?? "";
        github.audit?.set(LOG, `${log}garbage\n`);
        const outcome = await pull({});
        github.audit?.set(LOG, log);
        return outcome;
      },
      pause: () => {
        setPaused(true);
        return "switch";
      },
      resume: () => {
        setPaused(false);
        return "switch";
      },
      demotion: () => {
        github.issues.splice(0, github.issues.length, { ...DEMOTION });
        return "switch";
      },
      "person-closes": () => {
        github.issues.splice(0);
        return "switch";
      },
    };
    return {
      step: async (event) => (await EVENTS[event]?.()) ?? "no such event",
      state: async () => {
        github.pulls.clear();
        github.add(stubPull(9));
        run.out.splice(0);
        await go(true);
        const [said = ""] = run.out;
        const reasons = [
          ...(said.includes("the automation merge is paused") ? ["paused"] : []),
          ...(said.includes("switched off until a person closes") ? ["demoted"] : []),
        ];
        if (reasons.length === 0) expect(said).toBe("merge #9: dry run, would merge");
        return reasons.join("-and-") || "on";
      },
    };
  }

  const model = modelOf("merge");
  it.each(model.states)("goes every edge out of %s as the map says", async (state) => {
    expect(await replayed(model, state, world)).toEqual(edgesOf(model, state));
  });
});

describe("watch", () => {
  const OPTIONS: Readonly<Record<string, Parameters<typeof scene>[0]>> = {
    demoted: { reverted: 2 },
    good: {},
    unjudged: { snapshot: null },
  };

  function world(): World {
    const issues: ReturnType<typeof scene>["github"]["issues"] = [];
    const run = async (event: string) => {
      const { github, context } = scene(OPTIONS[event]);
      github.add(stubPull(9, { armed: true, mergeState: "BLOCKED" }));
      github.issues.push(...issues);
      const code = await reported(context, () => runWatch({ github: SNAPSHOT }, context));
      issues.splice(0, issues.length, ...github.issues);
      const did = [
        ...(github.pull(9).armed ? [] : ["disarm"]),
        ...(github.writes.some((write) => write.startsWith("comment")) ? ["say-it-is-gone"] : []),
        ...(event === "demoted" && github.writes.some((write) => /^(?:issue|edit)/.test(write))
          ? ["tell"]
          : []),
        ...(code === 0 ? [] : ["red-run"]),
      ];
      return did.join("-and-") || "nothing";
    };
    return {
      step: async (event) => {
        if (event !== "person-closes") return run(event);
        return issues.splice(0).length > 0 ? "merges-again" : "nothing";
      },
      state: () => {
        const [issue] = issues;
        const open = issue?.body.includes("recovered -->") === true ? "recovered" : "off";
        return Promise.resolve(issue === undefined ? "quiet" : open);
      },
    };
  }

  const model = modelOf("watch");
  it.each(model.states)("goes every edge out of %s as the map says", async (state) => {
    expect(await replayed(model, state, world)).toEqual(edgesOf(model, state));
  });
});

describe("revert", () => {
  /** The calls that fail in each kind of run. */
  const BROKEN: Readonly<Record<string, RegExp>> = {
    "red-and-refused": /^PUT pulls\/\d+\/merge$/,
    "red-and-cut-off": /^PUT pulls\/\d+\/merge$|^(?:POST|PATCH) issues(?:\/90\d)?$/,
    "red-and-mute": /^(?:GET|POST) issues\/30\/comments$|^(?:POST|PATCH) issues(?:\/90\d)?$/,
  };

  function world(): World {
    const run = mainLine();
    const { github, context } = run;
    let changes = 40;
    const has = (part: string) => github.log().some((line) => line.includes(part));
    const merged = () => github.writes.some((write) => write.startsWith("merge"));
    const later = () => {
      changes += 1;
      run.git(run.cwd, "pull", "-q", "--ff-only", "origin", "main");
      const file = `src/later-${String(changes)}.ts`;
      const commit = run.land(`Later (#${String(changes)})`, { [file]: "export {};\n" });
      return commit;
    };
    return {
      step: async (event) => {
        const commit = event === "later-red" ? later() : run.commit;
        // A flake of the same commit: one run failed once and passed.
        measured(run, commit, event === "doubt" ? ["fail", "pass"] : ["fail", "fail"]);
        const no = { status: 405, json: { message: "no" } };
        github.intercept = (name) => {
          if (BROKEN[event]?.test(name) !== true) return undefined;
          return event === "red-and-refused" ? no : null;
        };
        const before = { writes: github.writes.length, merged: merged() };
        const options = { commit, results: RESULT };
        const code = await reported(context, () => runRevert(options, context));
        const wrote = github.writes.slice(before.writes);
        if (merged() && !before.merged) return code === 0 ? "revert" : "revert-and-red-run";
        if (wrote.some((write) => write.startsWith("comment on #30"))) return "tell-author";
        if (wrote.some((write) => /^(?:issue|edit)/.test(write))) return "ask";
        return code === 0 ? "nothing" : "red-run";
      },
      state: () => {
        if (merged()) return Promise.resolve(github.comments.has(30) ? "reverted" : "untold");
        const told = github.issues.some(({ body }) => body.includes(run.commit));
        const taken = has(`revert revert ${run.commit} intended`) ? "cut-off" : "idle";
        return Promise.resolve(told ? "person-told" : taken);
      },
    };
  }

  const model = modelOf("revert");
  it.each(model.states)(
    "goes every edge out of %s as the map says",
    { timeout: 120_000 },
    async (state) => {
      expect(await replayed(model, state, world)).toEqual(edgesOf(model, state));
    },
  );
});
