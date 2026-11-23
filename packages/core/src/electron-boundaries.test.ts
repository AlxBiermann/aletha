import { describe, expect, it } from "vitest";
import { ElectronBoundariesError, electronBoundaries } from "./index.ts";
import type { ElectronBoundaryRule, ElectronLayout } from "./index.ts";

const layout = {
  main: "^src/main/",
  preload: "^src/preload/",
  renderer: "^src/renderer/",
};

const WITHOUT_SHARED = [
  "electron-renderer-no-node",
  "electron-renderer-no-electron",
  "electron-renderer-no-main",
  "electron-renderer-no-preload",
  "electron-preload-no-node",
  "electron-preload-no-main",
  "electron-main-no-renderer",
];
const SHARED = ["electron-shared-no-node", "electron-shared-no-process-code"];

/** The rule named `name`; fails the test when there is none. */
function ruleNamed(rules: ElectronBoundaryRule[], name: string): ElectronBoundaryRule {
  const found = rules.find((each) => each.name === name);
  if (found === undefined) throw new Error(`no rule ${name}`);
  return found;
}

/** The `to.path` of a rule; fails the test for a rule on dependency types. */
function pathOf(rule: ElectronBoundaryRule): string {
  if (!("path" in rule.to)) throw new Error(`${rule.name} has no to.path`);
  return rule.to.path;
}

/** The issues of the `ElectronBoundariesError` that `electronBoundaries(input)` throws. */
function refusal(input: unknown): readonly string[] {
  try {
    electronBoundaries(input as ElectronLayout);
  } catch (error) {
    if (error instanceof ElectronBoundariesError) return error.issues;
    throw error;
  }
  throw new Error("electronBoundaries accepted the layout");
}

describe("electronBoundaries", () => {
  it("returns the seven process rules in order without shared code, the nine with it", () => {
    expect(electronBoundaries(layout).map((rule) => rule.name)).toEqual(WITHOUT_SHARED);
    const withShared = electronBoundaries({ ...layout, shared: "^src/shared/" });
    expect(withShared.map((rule) => rule.name)).toEqual([...WITHOUT_SHARED, ...SHARED]);
  });

  it("makes every rule an error whose comment names its Electron source and its fix", () => {
    for (const rule of electronBoundaries({ ...layout, shared: "^src/shared/" })) {
      expect(rule.severity).toBe("error");
      expect(rule.comment).toMatch(/\(Electron: https:\/\/www\.electronjs\.org\/docs\/[^)]+\)\./);
      expect(rule.comment).toMatch(/\. Fix: \S.*\.$/);
    }
  });

  it("puts the given patterns into from.path and to.path", () => {
    const rules = electronBoundaries({ ...layout, shared: "^src/shared/" });
    expect(ruleNamed(rules, "electron-renderer-no-node")).toMatchObject({
      from: { path: "^src/renderer/" },
      to: { dependencyTypes: ["core"] },
    });
    expect(ruleNamed(rules, "electron-renderer-no-main").to).toEqual({ path: "^src/main/" });
    expect(ruleNamed(rules, "electron-renderer-no-preload").to).toEqual({
      path: "^src/preload/",
    });
    expect(ruleNamed(rules, "electron-preload-no-node").from).toEqual({ path: "^src/preload/" });
    expect(ruleNamed(rules, "electron-preload-no-main").to).toEqual({
      path: "(?:^src/main/)|(?:^electron/main$)",
    });
    expect(ruleNamed(rules, "electron-main-no-renderer")).toMatchObject({
      from: { path: "^src/main/" },
      to: { path: "^src/renderer/" },
    });
    expect(ruleNamed(rules, "electron-shared-no-node").from).toEqual({ path: "^src/shared/" });
    const shared = ruleNamed(rules, "electron-shared-no-process-code");
    expect(shared.from).toEqual({ path: "^src/shared/" });
    const electron = pathOf(ruleNamed(rules, "electron-renderer-no-electron"));
    expect(shared.to).toEqual({
      path: `(?:${electron})|(?:^src/main/)|(?:^src/preload/)|(?:^src/renderer/)`,
    });
  });

  it("matches electron and @electron/remote, resolved or not, but not look-alikes", () => {
    const rule = ruleNamed(electronBoundaries(layout), "electron-renderer-no-electron");
    const target = new RegExp(pathOf(rule));
    for (const hit of [
      "electron",
      "electron/renderer",
      "@electron/remote",
      "node_modules/electron/index.js",
      "node_modules/.pnpm/electron@45.4.1/node_modules/electron/index.js",
      "node_modules/@electron/remote/renderer/index.js",
    ]) {
      expect(target.test(hit), hit).toBe(true);
    }
    for (const miss of [
      "electron-store",
      "src/electron/app.js",
      "node_modules/electron-log/x.js",
    ]) {
      expect(target.test(miss), miss).toBe(false);
    }
  });

  it("returns fresh objects, so a consumer that edits one rule changes no other call's", () => {
    const first = electronBoundaries(layout);
    ruleNamed(first, "electron-renderer-no-node").from.path = "changed";
    expect(ruleNamed(electronBoundaries(layout), "electron-renderer-no-node").from.path).toBe(
      "^src/renderer/",
    );
  });

  it("refuses a missing, empty or invalid pattern and an unknown key, naming the key", () => {
    expect(refusal({ main: layout.main, preload: layout.preload })).toEqual([
      "renderer: expected a regular expression (a string)",
    ]);
    expect(refusal({ ...layout, main: "" })).toEqual(["main: must not be empty"]);
    expect(refusal({ ...layout, preload: "(" })).toEqual([
      "preload: is not a valid regular expression",
    ]);
    expect(refusal({ ...layout, render: "^src/" })).toEqual([
      "render: unknown key; expected main, preload, renderer, shared",
    ]);
    expect(() => electronBoundaries({ ...layout, shared: "[" })).toThrow(/^shared: /);
  });
});
