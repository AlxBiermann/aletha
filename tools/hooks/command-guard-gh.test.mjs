import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCommand } from "./command-guard.mjs";
import { ruleVerdict } from "./command-guard-gh.mjs";

// What the mocked `ghRule` and `requestRule` return; `real` keeps the actual rules.
const stub = vi.hoisted(() => ({ real: true, value: undefined }));

vi.mock("./command-guard-rules.mjs", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    ghRule: (...args) => (stub.real ? actual.ghRule(...args) : stub.value),
    requestRule: (...args) => (stub.real ? actual.requestRule(...args) : stub.value),
  };
});

afterEach(() => {
  stub.real = true;
  stub.value = undefined;
});

const UNKNOWN = /a rule of this guard returned no verdict it knows/;
const BROKEN = [null, 42, "", "nope", "constructor"];

describe("ruleVerdict", () => {
  it("allows only undefined and passes a key on", () => {
    expect(ruleVerdict(undefined)).toBeNull();
    expect(ruleVerdict("merge")).toBe("merge");
  });

  it.each([null, 42, "", {}])("turns %o into unknownRule", (value) => {
    expect(ruleVerdict(value)).toBe("unknownRule");
  });
});

describe("a rule that breaks its contract fails closed", () => {
  it.each(BROKEN.flatMap((value) => ["gh zzz", "curl zzz", "wget zzz"].map((cmd) => [cmd, value])))(
    "%s with the rule returning %o is denied",
    (cmd, value) => {
      stub.real = false;
      stub.value = value;
      const verdict = checkCommand(cmd);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toMatch(UNKNOWN);
    },
  );

  it.each(["gh zzz", "curl zzz", "wget zzz"])(
    "%s with the rule returning undefined passes",
    (cmd) => {
      stub.real = false;
      expect(checkCommand(cmd)).toEqual({ allowed: true, reason: null });
    },
  );

  it("keeps the message of a known key", () => {
    expect(checkCommand("gh pr merge 1").reason).toMatch(/`gh pr merge` and API merges/);
  });
});
