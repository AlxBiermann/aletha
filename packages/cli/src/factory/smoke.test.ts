import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSmokeResult } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { factoryScene } from "../testing/index.ts";
import { reported } from "./config.ts";
import { runRevert } from "./revert.ts";
import { runSmoke } from "./smoke.ts";
import type { SmokeStep } from "./smoke.ts";

const { removeScenes, scene } = factoryScene;
afterEach(removeScenes);

const RESULT = "result.json";
type Scene = ReturnType<typeof scene>;

/** A step that takes `seconds` and passes when its next entry of `verdicts` says so. */
function step(run: Scene, id: string, seconds: number, verdicts: boolean[]): SmokeStep {
  return {
    id,
    run: () => {
      run.clock.now += seconds * 1000;
      return Promise.resolve(verdicts.shift() === true ? "pass" : "fail");
    },
  };
}

async function smoke(run: Scene, steps: SmokeStep[] | undefined, seconds?: number) {
  const code = await reported(run.context, () =>
    runSmoke({ results: RESULT, seconds }, run.context, steps),
  );
  const file = join(run.cwd, RESULT);
  const written = existsSync(file)
    ? parseSmokeResult(JSON.parse(readFileSync(file, "utf8")))
    : null;
  return { code, written };
}
const small = () => scene({ changes: 1, snapshot: null });

describe("smoke results", () => {
  it("hold both runs of a red step, one run of a green one, and when it first was red", async () => {
    const run = small();
    const steps = [
      step(run, "gate:test", 5, [true]),
      step(run, "drive:cart", 5, [false, true]),
      step(run, "drive:pay", 5, [false, false]),
    ];
    const { code, written } = await smoke(run, steps);
    expect(code).toBe(1);
    expect(written).toEqual({
      schema: 1,
      run: "local",
      commit: run.github.tip,
      redSince: "2026-12-22T10:00:10.000Z",
      steps: [
        { id: "gate:test", runs: ["pass"] },
        { id: "drive:cart", runs: ["fail", "pass"] },
        { id: "drive:pay", runs: ["fail", "fail"] },
      ],
    });
    expect(run.out.at(-1)).toContain(": red");
  });

  it("call a flake green: exit 0", async () => {
    const run = small();
    expect((await smoke(run, [step(run, "drive:cart", 1, [false, true])])).code).toBe(0);
    expect(run.out.at(-1)).toContain(": flaky");
  });

  it("call a step the time limit ended not measured, never red, and start no later one", async () => {
    const run = small();
    const steps = [
      step(run, "gate:test", 20, [true]),
      step(run, "drive:cart", 10, [false]),
      step(run, "drive:pay", 10, [true]),
    ];
    const { code, written } = await smoke(run, steps, 30);
    expect(code).toBe(1);
    expect(written?.steps.map(({ runs }) => runs)).toEqual([
      ["pass"],
      ["unmeasured"],
      ["unmeasured"],
    ]);
    expect(written?.redSince).toBeNull();
  });

  it("call what could not start or was killed not measured: it reverts nobody's change", async () => {
    for (const command of ["no-such-tool test", "kill -9 $$"]) {
      const run = small();
      const checks = [{ id: "test", phase: "exec", run: command }];
      writeFileSync(join(run.cwd, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
      const { code, written } = await smoke(run, undefined);
      expect([code, written?.steps]).toEqual([1, [{ id: "gate:test", runs: ["unmeasured"] }]]);
    }
  });

  it("call two checks that failed once each a flake: red is the same check twice", async () => {
    const run = small();
    const flip = (name: string, failsOn: number) =>
      `n=$(cat ${name}.n 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${name}.n; test $n -ne ${String(failsOn)}`;
    const checks = [
      { id: "one", phase: "exec", run: flip("one", 1) },
      { id: "two", phase: "exec", run: flip("two", 1) },
    ];
    writeFileSync(join(run.cwd, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
    const { code, written } = await smoke(run, undefined);
    expect(code).toBe(0);
    expect(written?.steps).toEqual([
      { id: "gate:one", runs: ["fail", "pass"] },
      { id: "gate:two", runs: ["fail", "pass"] },
    ]);
  });

  it("say what is missing: without a gate and a verified feature nothing is measured", async () => {
    const run = small();
    const { code, written } = await smoke(run, undefined);
    expect([code, written?.steps]).toEqual([1, []]);
    expect(run.out).toContain("no verified feature: only the checks guard the main line");
  });

  it("leave no file of an earlier run behind when the gate's config is refused", async () => {
    const run = small();
    writeFileSync(join(run.cwd, RESULT), "{}");
    writeFileSync(join(run.cwd, ".aletha/gate.json"), "{");
    const { code, written } = await smoke(run, undefined);
    expect([code, written]).toEqual([1, null]);
    expect(run.err[0]).toBe("factory smoke: the gate refused:");
  });
});

describe("refuses a result file", () => {
  const good = (commit: string) => ({
    schema: 1,
    run: "local",
    commit,
    redSince: "2026-12-22T09:58:00.000Z",
    steps: [{ id: "gate:test", runs: ["fail", "fail"] }],
  });

  async function judged(change: object | string, link = false) {
    const run = small();
    const text =
      typeof change === "string" ? change : JSON.stringify({ ...good(run.github.tip), ...change });
    const file = join(run.cwd, RESULT);
    if (link) symlinkSync("/etc/hosts", file);
    else writeFileSync(file, text);
    let requests = 0;
    run.context.fetch = () => {
      requests += 1;
      return Promise.reject(new Error("offline"));
    };
    const options = { commit: run.github.tip, results: RESULT };
    const code = await reported(run.context, () => runRevert(options, run.context));
    expect(code).toBe(1);
    expect(requests).toBe(0);
    return run.err.join("\n");
  }

  it.each<[string, object | string, RegExp]>([
    ["of another commit", { commit: "b".repeat(40) }, /not this run's: it measured b{40}/],
    ["of another run", { run: "77.1" }, /not this run's: it is of the run 77\.1/],
    ["red in the future", { redSince: "2027-01-01T00:00:00.000Z" }, /lies in the future/],
    ["with a key of its own", { command: "rm" }, /invalid:\n {2}command: unknown key/],
    ["that is not JSON", "{", /the result file is invalid/],
    ["over 1 MiB", " ".repeat(1024 * 1024 + 1), /no regular file up to 1 MiB/],
  ])("%s, before any request", async (_name, change, message) => {
    expect(await judged(change)).toMatch(message);
  });

  it("that is a link, before any request", async () => {
    expect(await judged("", true)).toMatch(/no regular file/);
  });
});
