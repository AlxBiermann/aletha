import { describe, expect, it } from "vitest";
import { checkPhase, initialGateConfig, parseGateConfig } from "./index.ts";

describe("initialGateConfig: build checks", () => {
  it("puts the build rows after the script rows in the given order, phase exec, before the ratchet", () => {
    const buildChecks = [
      { id: "maven-verify", run: " ./mvnw -B verify " },
      { id: "go-test", run: "go test ./..." },
    ];
    const planned = initialGateConfig({
      cli: "pnpm exec aletha",
      eslint: "pnpm exec eslint",
      typescript: false,
      scripts: { names: ["test", "lint"], run: "pnpm run" },
      buildChecks,
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.slice(0, 5).map((check) => `${check.id}:${checkPhase(check)}`)).toEqual([
      "lint:exec",
      "test:exec",
      "maven-verify:exec",
      "go-test:exec",
      "ratchet:static",
    ]);
    expect(planned.checks.slice(2, 4)).toEqual([
      { id: "maven-verify", run: "./mvnw -B verify" },
      { id: "go-test", run: "go test ./..." },
    ]);
  });
});

describe("initialGateConfig without eslint", () => {
  it("plans no ratchet row, keeps the other rows, and the parser accepts it", () => {
    const planned = initialGateConfig({
      cli: "npx aletha",
      typescript: false,
      scripts: { names: ["test"], run: "npm run" },
      buildChecks: [{ id: "cargo-test", run: "cargo test --locked" }],
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.map((check) => check.id)).toEqual([
      "test",
      "cargo-test",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
      "evidence",
    ]);
  });

  it("plans no script row without scripts, as for a root without package.json", () => {
    const planned = initialGateConfig({
      cli: "npx --yes aletha@0.0.0",
      typescript: false,
      buildChecks: [{ id: "cargo-test", run: "cargo test --locked" }],
    });
    expect(planned.checks.map((check) => check.id)).toEqual([
      "cargo-test",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
      "evidence",
    ]);
  });
});
