import { describe, expect, it } from "vitest";
import {
  WORKERS_ENV,
  ciWorkers,
  defaultWorkers,
  vitestArgs,
  workerCount,
  workersDetail,
} from "./test-workers.mjs";

const CONFIG = ["run", "--config", "vitest.config.ts"];
const CI = { CI: "true", GITHUB_ACTIONS: "true" };

describe("test worker cap", () => {
  it("outside CI caps vitest at half the cores, at least 2", () => {
    expect(vitestArgs({}, 2).args).toEqual([...CONFIG, "--maxWorkers=2", "--reporter=dot"]);
    expect(vitestArgs({}, 10).args).toEqual([...CONFIG, "--maxWorkers=5", "--reporter=dot"]);
    expect(vitestArgs({}, 32).args).toEqual([...CONFIG, "--maxWorkers=16", "--reporter=dot"]);
    expect([1, 3, 11].map(defaultWorkers)).toEqual([2, 2, 5]);
  });

  it("CI=true alone is no CI: agent shells set it, so the cap stays", () => {
    expect(workerCount({ CI: "true" }, 10)).toEqual({ workers: 5 });
  });

  it("in CI (GITHUB_ACTIONS=true) vitest gets every core, at least 2", () => {
    expect(vitestArgs(CI, 2)).toEqual({
      args: [...CONFIG, "--maxWorkers=2", "--reporter=dot"],
      workers: 2,
    });
    expect(vitestArgs({ GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      ...CONFIG,
      "--maxWorkers=4",
      "--reporter=dot",
    ]);
    expect(workerCount(CI, 1)).toEqual({ workers: 2 });
    expect([1, 2, 4, 16].map(ciWorkers)).toEqual([2, 2, 4, 16]);
  });

  it(`${WORKERS_ENV} wins, in and outside CI`, () => {
    expect(workerCount({ [WORKERS_ENV]: "3" }, 10)).toEqual({ workers: 3 });
    expect(workerCount({ [WORKERS_ENV]: "3", ...CI }, 2)).toEqual({ workers: 3 });
    expect(workerCount({ [WORKERS_ENV]: "12" }, 2)).toEqual({ workers: 12 });
    expect(vitestArgs({ [WORKERS_ENV]: "1", ...CI }, 4).args).toEqual([
      ...CONFIG,
      "--maxWorkers=1",
      "--reporter=dot",
    ]);
  });

  it.each(["0", "zero", "", "2.5", "-1", " 4", "50%", "007"])(
    `refuses ${WORKERS_ENV}=%j, naming the variable`,
    (value) => {
      const result = vitestArgs({ [WORKERS_ENV]: value }, 10);
      expect(result.args).toBeUndefined();
      expect(result.error).toBe(
        `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (5 here: half the cores outside CI, every core in CI, at least 2)`,
      );
    },
  );

  it(`a refused ${WORKERS_ENV} in CI names CI's default`, () => {
    expect(vitestArgs({ [WORKERS_ENV]: "zero", ...CI }, 2).error).toMatch(
      /^TRELLIS_TEST_WORKERS="zero" is not .* \(2 here: /,
    );
  });

  it("--durations names the cores and the workers", () => {
    expect(workersDetail(2, 2)).toBe("2 cores, --maxWorkers=2");
    expect(workersDetail(1, 2)).toBe("1 core, --maxWorkers=2");
  });
});
