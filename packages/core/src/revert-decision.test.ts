import { describe, expect, it } from "vitest";
import { revertDecision } from "./index.ts";
import type { MainChange, RevertInput } from "./index.ts";

const sha = (index: number) => String(index).repeat(40);
const NOW = new Date("2026-12-22T10:00:00Z");

const change = (
  index: number,
  state: MainChange["state"],
  more: Partial<MainChange> = {},
): MainChange => ({
  commit: sha(index),
  mergedAt: `2026-12-22T0${String(index)}:00:00Z`,
  pr: index,
  kind: "change",
  revertedBy: null,
  files: [`src/${String(index)}.ts`],
  state,
  ...more,
});

const decide = (changes: MainChange[], at: number, more: Partial<RevertInput> = {}) =>
  revertDecision({
    commit: sha(at),
    verdict: "red",
    changes,
    policy: { protectedPaths: ["tools/**"] },
    now: NOW,
    ...more,
  });
const outcome = (...args: Parameters<typeof decide>) => {
  const decision = decide(...args);
  if (decision.action === "revert") return decision.change.commit;
  if (decision.action === "none") return decision.why;
  const { reasons, candidates } = decision;
  return { reasons, candidates: candidates.map(({ pr }) => pr) };
};

describe("chooses one change", () => {
  it("the first red one after the last green one", () => {
    expect(outcome([change(1, "green"), change(2, "red")], 2)).toBe(sha(2));
  });

  it("also with later changes on other files, whatever is known of them", () => {
    expect(outcome([change(1, "green"), change(2, "red"), change(3, "unknown")], 2)).toBe(sha(2));
  });

  it("none when the main line is green, green again, or the change is undone already", () => {
    const changes = [change(1, "green"), change(2, "red")];
    expect(outcome(changes, 2, { verdict: "green" })).toBe("the main line is green");
    expect(outcome([...changes, change(3, "green")], 2)).toBe(
      "the main line is green again at 3333333",
    );
    const undone = change(2, "red", { revertedBy: sha(3) });
    const revert = change(3, "unknown", { kind: "revert" });
    expect(outcome([change(1, "green"), undone, revert], 2)).toBe(
      "it was already reverted by 3333333",
    );
    // The next change was merged before the revert, and is red for the same reason.
    const late = change(4, "unknown", { kind: "revert" });
    const between = [
      change(1, "green"),
      change(2, "red", { revertedBy: sha(4) }),
      change(3, "red"),
    ];
    expect(outcome([...between, late], 3)).toBe("2222222 was already reverted by 4444444");
  });
});

describe("leaves it to a human", () => {
  const only = (more: Partial<MainChange>, rest: MainChange[] = []) =>
    outcome([change(1, "green"), change(2, "red", more), ...rest], 2);

  it("a flake and a commit that was not measured", () => {
    const changes = [change(1, "green"), change(2, "unknown")];
    expect(outcome(changes, 2, { verdict: "flaky" })).toEqual({
      reasons: ["it failed and passed on the same commit: a flake is no reason to revert"],
      candidates: [2],
    });
    expect(outcome(changes, 2, { verdict: "unmeasured" })).toEqual({
      reasons: ["the commit was not measured: nothing ran, or it was cut off"],
      candidates: [2],
    });
  });

  it("several candidates: all of them are named, none is chosen", () => {
    const changes = [
      change(1, "green"),
      change(2, "unknown"),
      change(3, "unknown"),
      change(4, "red"),
    ];
    expect(outcome(changes, 4)).toEqual({
      reasons: ["several changes were merged between the last green and the first red result"],
      candidates: [2, 3, 4],
    });
  });

  it("a main line nobody ever saw green, and a commit that is not on it", () => {
    expect(outcome([change(1, "unknown"), change(2, "red")], 2)).toEqual({
      reasons: ["no change before it is known to be green"],
      candidates: [1, 2],
    });
    expect(outcome([change(1, "green")], 9)).toEqual({
      reasons: ["it is not on the default branch"],
      candidates: [],
    });
  });

  it.each<[string, Partial<MainChange>, string]>([
    ["a revert", { kind: "revert" }, "2222222 is itself a revert"],
    ["a direct push", { pr: null }, "2222222 was not merged from a pull request"],
    [
      "a migration",
      { files: ["db/migrations/7.sql"] },
      "it touches migrations, which no automation changes",
    ],
    ["a protected path", { files: ["tools/x.ts"] }, "it touches a protected path"],
  ])("%s", (_name, more, reason) => {
    expect(only(more)).toMatchObject({ reasons: [reason] });
  });

  it("a main line that is still red after the revert, at the revert itself and later", () => {
    const undone = change(2, "red", { revertedBy: sha(3) });
    const revert = change(3, "red", { kind: "revert" });
    const history = [change(1, "green"), undone, revert, change(4, "red")];
    for (const at of [3, 4]) {
      expect(outcome(history, at)).toMatchObject({
        reasons: ["the main line is still red after 3333333 reverted a change"],
      });
    }
  });

  it("a later red commit: it can have another cause than the first red change", () => {
    expect(outcome([change(1, "green"), change(2, "red"), change(3, "red")], 3)).toEqual({
      reasons: ["the main line was red before this change already, since 2222222"],
      candidates: [2, 3],
    });
  });

  it("a later change on the same files", () => {
    expect(only({}, [change(3, "unknown", { files: ["src/2.ts"] })])).toMatchObject({
      reasons: ["3333333 changed the same files later"],
    });
  });

  it("the third revert of the day, not the second, nor one of the day before", () => {
    const reverts = (days: string[]) =>
      days.map((day, index) =>
        change(6 + index, "unknown", { kind: "revert", mergedAt: `${day}T11:00:00Z` }),
      );
    const history = (days: string[]) => [...reverts(days), change(1, "green"), change(2, "red")];
    expect(outcome(history(["2026-12-21"]), 2)).toBe(sha(2));
    expect(outcome(history(["2026-12-20", "2026-12-21"]), 2)).toBe(sha(2));
    expect(outcome(history(["2026-12-21", "2026-12-21"]), 2)).toMatchObject({
      reasons: ["2 reverts were merged in the last 24 hours"],
    });
  });

  it("with every reason", () => {
    const more = { kind: "revert", files: ["tools/auth/a.ts"] } as const;
    expect(only(more)).toMatchObject({
      reasons: [
        "2222222 is itself a revert",
        "it touches auth, which no automation changes",
        "it touches a protected path",
      ],
    });
  });
});
