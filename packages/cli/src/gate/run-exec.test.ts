import { describe, expect, it } from "vitest";
import { notRun, shellResult } from "./run-exec.ts";

const run = { signal: null, error: null, output: "partial", timedOut: true, overflow: false };

describe("shellResult: a check the budget cut off", () => {
  it("is unfinished when the budget's kill ended it", () => {
    const killed = shellResult({ id: "slow" }, { ...run, code: null, signal: "SIGKILL" }, 3);
    expect(killed).toMatchObject({ id: "slow", status: "fail", unfinished: true });
  });

  it("finished when it exited by itself as the budget ran out: its exit code may be a verdict", () => {
    const exited = shellResult({ id: "late" }, { ...run, code: 1 }, 3);
    expect(exited).toMatchObject({ id: "late", status: "fail" });
    expect(exited).not.toHaveProperty("unfinished");
  });

  it("a check killed by another signal, or that could not start, is not unfinished", () => {
    const signal = { ...run, timedOut: false, code: null, signal: "SIGTERM" as const };
    expect(shellResult({ id: "x" }, signal, 3)).not.toHaveProperty("unfinished");
    const error = { ...run, timedOut: false, code: null, error: "spawn /bin/sh ENOENT" };
    expect(shellResult({ id: "x" }, error, 3)).not.toHaveProperty("unfinished");
    expect(notRun("y", 3)).toMatchObject({ unfinished: true });
  });
});
