import { describe, expect, it } from "vitest";
import { initialGateConfig, parseGateConfig, ratchetCommands } from "./index.ts";

const PNPM = { cli: "pnpm exec aletha", eslint: "pnpm exec eslint" };
const PLAN = { ...PNPM, typescript: false };

describe("the built-in rows of the planned gate", () => {
  it("has only the ratchet and the built-ins for a repo without those scripts", () => {
    const config = initialGateConfig({
      ...PLAN,
      scripts: { names: ["build", "lint:fix", "pretest"], run: "pnpm run" },
    });
    expect(config.checks.map((check) => check.id)).toEqual([
      "ratchet",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
      "evidence",
    ]);
    expect(() => parseGateConfig(config)).not.toThrow();
  });

  it("gives each row an adopter can not follow by default its own fix, naming the repo's CLI", () => {
    const fixes = new Map(initialGateConfig(PLAN).checks.map(({ id, fix }) => [id, fix]));
    const commands = ratchetCommands(PNPM);
    expect(fixes.get("skills")).toBeUndefined();
    expect(fixes.get("ratchet")).toContain(`\`${commands.init}\``);
    expect(fixes.get("ratchet")).toContain(`\`${commands.update}\``);
    expect(fixes.get("ratchet")).toContain("install eslint and every package");
    expect(fixes.get("corrections")).toContain(".aletha/corrections.jsonl is missing: create it");
    expect(fixes.get("corrections")).toContain("`pnpm exec aletha correct add --class");
    expect(fixes.get("feature-map")).toContain("`create-verification-skill` skill");
    expect(fixes.get("map-drift")).toContain("`pnpm exec aletha verify drive <feature> --record`");
    expect(fixes.get("evidence")).toContain("`pnpm exec aletha evidence run <P-id>");
    for (const fix of fixes.values()) {
      expect(fix ?? "").not.toMatch(/verify-aletha|`correct` skill|\n/);
    }
  });
});
