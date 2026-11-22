import { describe, expect, it } from "vitest";
import { WORKERS_ENV, defaultWorkers, vitestArgs, workerArgs } from "./test-workers.mjs";

const CONFIG = ["run", "--config", "vitest.config.ts"];

describe("test worker cap", () => {
  it("outside CI caps vitest at half the cores, at least 2", () => {
    expect(vitestArgs({}, 2).args).toEqual([...CONFIG, "--maxWorkers=2", "--reporter=dot"]);
    expect(vitestArgs({}, 10).args).toEqual([...CONFIG, "--maxWorkers=5", "--reporter=dot"]);
    expect(vitestArgs({}, 32).args).toEqual([...CONFIG, "--maxWorkers=16", "--reporter=dot"]);
    expect([1, 3, 11].map(defaultWorkers)).toEqual([2, 2, 5]);
  });

  it("CI=true alone is no CI: agent shells set it, so the cap stays", () => {
    expect(workerArgs({ CI: "true" }, 10).args).toEqual(["--maxWorkers=5"]);
  });

  it("in CI (GITHUB_ACTIONS=true) no cap is passed", () => {
    expect(vitestArgs({ CI: "true", GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      ...CONFIG,
      "--reporter=dot",
    ]);
  });

  it(`${WORKERS_ENV} wins, in and outside CI`, () => {
    expect(workerArgs({ [WORKERS_ENV]: "3" }, 10).args).toEqual(["--maxWorkers=3"]);
    expect(workerArgs({ [WORKERS_ENV]: "12" }, 2).args).toEqual(["--maxWorkers=12"]);
    expect(workerArgs({ [WORKERS_ENV]: "1", GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      "--maxWorkers=1",
    ]);
  });

  it.each(["0", "zero", "", "2.5", "-1", " 4", "50%", "007"])(
    `refuses ${WORKERS_ENV}=%j, naming the variable`,
    (value) => {
      const result = vitestArgs({ [WORKERS_ENV]: value }, 10);
      expect(result.args).toBeUndefined();
      expect(result.error).toBe(
        `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (5 on this machine, vitest's own in CI)`,
      );
    },
  );
});
