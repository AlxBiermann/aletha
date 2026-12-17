import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import plugin from "./index.ts";
import { messageContract, type ContractPlugin } from "@aletha/core";

// Vite's `import.meta.glob`, which vitest provides: the plugin's sources as text, without the Node
// types the package leaves out.
declare global {
  interface ImportMeta {
    glob(
      patterns: string[],
      options: { query: "?raw"; import: "default"; eager: true },
    ): Record<string, string>;
  }
}

/** A hand-built plugin whose `node` preset, and each of `more`, registers it as `aletha`. */
function pluginWith(
  rules: ContractPlugin["rules"],
  presetRules: Record<string, unknown>,
  more: Record<string, Record<string, unknown>> = {},
): ContractPlugin {
  const built: ContractPlugin = { rules, configs: {} };
  for (const [name, presetRulesOf] of Object.entries({ node: presetRules, ...more })) {
    built.configs[name] = { plugins: { aletha: built }, rules: presetRulesOf };
  }
  return built;
}

/**
 * Imports and re-exports of `eslint` that are not `import type …` / `export type …`. Under
 * `verbatimModuleSyntax` and type stripping, `import { type X } from "eslint"` still loads
 * `eslint`; dependency-cruiser counts it as type-only, so this test is what holds the plugin to
 * `import type`.
 */
function eslintValueImports(source: string): string[] {
  return [...source.matchAll(/^(?:import|export)\s([^;]*?)\s*from\s*["']eslint(?:\/[^"']*)?["']/gm)]
    .filter(([, clause]) => !clause?.startsWith("type "))
    .map(([statement]) => statement);
}

describe("plugin", () => {
  it("names itself after its npm package eslint-plugin-aletha, with its package's version", () => {
    expect(plugin.meta).toEqual({ name: "eslint-plugin-aletha", version: packageJson.version });
  });

  it("the node preset registers the plugin as aletha and turns its rules on", () => {
    expect(plugin.configs.node.name).toBe("aletha/node");
    expect(plugin.configs.node.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.node.rules).toEqual({
      "aletha/no-comments": "error",
      "aletha/no-imperative-timers": "error",
      "aletha/no-swallowed-catch": "error",
    });
    expect(plugin.configs.node.files).toBeUndefined();
    expect(plugin.configs.node.ignores).toBeUndefined();
  });

  it("the react preset registers the plugin as aletha and turns no-use-effect on", () => {
    expect(plugin.configs.react.name).toBe("aletha/react");
    expect(plugin.configs.react.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.react.rules).toEqual({ "aletha/no-use-effect": "error" });
    expect(plugin.configs.react.files).toBeUndefined();
    expect(plugin.configs.react.ignores).toBeUndefined();
  });

  it("the electron preset registers the plugin as aletha and turns no-unsafe-web-preferences on", () => {
    expect(plugin.configs.electron.name).toBe("aletha/electron");
    expect(plugin.configs.electron.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.electron.rules).toEqual({
      "aletha/no-unsafe-web-preferences": "error",
    });
    expect(plugin.configs.electron.files).toBeUndefined();
    expect(plugin.configs.electron.ignores).toBeUndefined();
  });

  it("the angular preset turns on no-unmanaged-subscribe and no-derived-state-effect", () => {
    expect(plugin.configs.angular.name).toBe("aletha/angular");
    expect(plugin.configs.angular.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.angular.rules).toEqual({
      "aletha/no-derived-state-effect": "error",
      "aletha/no-unmanaged-subscribe": "error",
    });
    expect(plugin.configs.angular.files).toBeUndefined();
    expect(plugin.configs.angular.ignores).toBeUndefined();
  });

  it("the vue preset registers the plugin as aletha and turns no-derived-watch on", () => {
    expect(plugin.configs.vue.name).toBe("aletha/vue");
    expect(plugin.configs.vue.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.vue.rules).toEqual({ "aletha/no-derived-watch": "error" });
    expect(plugin.configs.vue.files).toBeUndefined();
    expect(plugin.configs.vue.ignores).toBeUndefined();
  });

  it("the solid preset registers the plugin as aletha and turns no-derived-create-effect on", () => {
    expect(plugin.configs.solid.name).toBe("aletha/solid");
    expect(plugin.configs.solid.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.solid.rules).toEqual({ "aletha/no-derived-create-effect": "error" });
    expect(plugin.configs.solid.files).toBeUndefined();
    expect(plugin.configs.solid.ignores).toBeUndefined();
  });

  it("the test preset registers the plugin as aletha and turns no-flake-workarounds and no-imperative-timers on", () => {
    expect(plugin.configs.test.name).toBe("aletha/test");
    expect(plugin.configs.test.plugins).toEqual({ aletha: plugin });
    expect(plugin.configs.test.rules).toEqual({
      "aletha/no-flake-workarounds": "error",
      "aletha/no-imperative-timers": "error",
    });
    expect(plugin.configs.test.files).toBeUndefined();
    expect(plugin.configs.test.ignores).toBeUndefined();
  });

  it("node, react, electron, vue, solid and test stack in one config: each preset's rule reports", () => {
    const code = [
      'import { BrowserWindow } from "electron";',
      'import { useEffect } from "react";',
      'import { createEffect, createSignal } from "solid-js";',
      "setTimeout(run);",
      "useEffect(run);",
      "new BrowserWindow({ webPreferences: { sandbox: false } });",
      'it.skip("starts", run);',
      "watch(first, (a) => { fullName.value = a; });",
      'const [, setFull] = createSignal("");',
      "createEffect(() => setFull(first()));",
    ].join("\n");
    const { node, react, electron, vue, solid, test } = plugin.configs;
    const configs = [node, react, electron, vue, solid, test];
    const messages = new Linter().verify(code, configs, "main.js");
    expect(messages.map(({ line, ruleId }) => `${String(line)} ${String(ruleId)}`)).toEqual([
      "4 aletha/no-imperative-timers",
      "5 aletha/no-use-effect",
      "6 aletha/no-unsafe-web-preferences",
      "7 aletha/no-flake-workarounds",
      "8 aletha/no-derived-watch",
      "10 aletha/no-derived-create-effect",
    ]);
  });

  it("a second plugin object registered as aletha fails ESLint's config validation", () => {
    const copy = { ...plugin };
    const stacked = [plugin.configs.node, { plugins: { aletha: copy } }];
    expect(() => new Linter().verify("", stacked, "main.js")).toThrow(
      'Cannot redefine plugin "aletha"',
    );
  });

  it("imports eslint only with `import type`, so nothing loads it at run time", () => {
    const sources = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    const valueImports = Object.entries(sources).flatMap(([file, source]) =>
      eslintValueImports(source).map((statement) => `${file}: ${statement}`),
    );
    expect(Object.keys(sources)).toEqual(
      expect.arrayContaining([
        "./rules/no-comments.ts",
        "./rules/no-flake-workarounds.ts",
        "./rules/no-flake-workarounds-forms.ts",
        "./rules/no-flake-workarounds-roots.ts",
        "./rules/no-imperative-timers.ts",
        "./rules/no-swallowed-catch.ts",
        "./rules/no-unmanaged-subscribe.ts",
        "./rules/no-unsafe-web-preferences.ts",
        "./rules/no-use-effect.ts",
        "./rules/no-derived-watch.ts",
        "./rules/no-derived-create-effect.ts",
        "./rules/no-derived-state-effect.ts",
      ]),
    );
    expect(valueImports).toEqual([]);
  });

  it("the import scan rejects value and inline-type imports and re-exports of eslint", () => {
    const source = [
      'import type { Rule } from "eslint";',
      'export type { Linter } from "eslint";',
      'import { Linter } from "eslint";',
      'import {\n  type Scope,\n} from "eslint/use-at-your-own-risk";',
      'export { type ESLint } from "eslint";',
    ].join("\n");
    expect(eslintValueImports(source)).toEqual([
      'import { Linter } from "eslint"',
      'import {\n  type Scope,\n} from "eslint/use-at-your-own-risk"',
      'export { type ESLint } from "eslint"',
    ]);
  });
});

describe("message contract", () => {
  it("holds for the real plugin", () => {
    expect(messageContract(plugin)).toEqual([]);
  });

  it("covers no-comments, which the node preset turns on as error", () => {
    expect(plugin.rules["no-comments"].meta?.messages).toHaveProperty("comment");
    expect(plugin.configs.node.rules?.["aletha/no-comments"]).toBe("error");
  });

  it("covers no-use-effect, which the react preset turns on as error", () => {
    expect(plugin.rules["no-use-effect"].meta?.messages).toHaveProperty("effect");
    expect(plugin.configs.react.rules?.["aletha/no-use-effect"]).toBe("error");
  });

  it("covers no-derived-watch, which the vue preset turns on as error", () => {
    expect(plugin.rules["no-derived-watch"].meta?.messages).toEqual({
      derived: expect.stringContaining(". Fix: derive it with `computed(") as string,
    });
    expect(plugin.configs.vue.rules?.["aletha/no-derived-watch"]).toBe("error");
  });

  it("covers no-derived-create-effect, which the solid preset turns on as error", () => {
    expect(plugin.rules["no-derived-create-effect"].meta?.messages).toEqual({
      derived: expect.stringContaining(". Fix: derive the value with `createMemo(") as string,
    });
    expect(plugin.configs.solid.rules?.["aletha/no-derived-create-effect"]).toBe("error");
  });

  it("covers no-flake-workarounds, which the test preset turns on as error", () => {
    expect(plugin.rules["no-flake-workarounds"].meta?.messages).toEqual({
      skipped: expect.stringContaining(". Fix: ") as string,
      retried: expect.stringContaining(". Fix: ") as string,
      slept: expect.stringContaining(". Fix: ") as string,
    });
    expect(plugin.configs.test.rules?.["aletha/no-flake-workarounds"]).toBe("error");
  });

  it("covers both no-derived-state-effect fixes in the angular preset", () => {
    expect(plugin.rules["no-derived-state-effect"].meta?.messages).toEqual({
      effect: expect.stringContaining(". Fix: derive it with `computed(() => …)`") as string,
      onChanges: expect.stringContaining(". Fix: declare the inputs with `input()`") as string,
    });
    expect(messageContract(plugin)).toEqual([]);
  });

  it("covers no-unmanaged-subscribe, which the angular preset turns on as error", () => {
    expect(plugin.rules["no-unmanaged-subscribe"].meta?.messages).toHaveProperty("unmanaged");
    expect(plugin.configs.angular.rules?.["aletha/no-unmanaged-subscribe"]).toBe("error");
  });

  it("covers no-unsafe-web-preferences, which the electron preset turns on as error", () => {
    expect(plugin.rules["no-unsafe-web-preferences"].meta?.messages).toHaveProperty("unsafe");
    expect(plugin.configs.electron.rules?.["aletha/no-unsafe-web-preferences"]).toBe("error");
  });

  it("covers no-swallowed-catch, which the node preset turns on as error", () => {
    expect(plugin.rules["no-swallowed-catch"].meta?.messages).toHaveProperty("swallowed");
    expect(plugin.configs.node.rules?.["aletha/no-swallowed-catch"]).toBe("error");
  });

  it("names a rule and message id whose message lacks a fix", () => {
    const bad = pluginWith(
      {
        "no-guess": { meta: { messages: { guess: "Do not guess." } } },
        "no-fix-text": { meta: { messages: { empty: "Bad. Fix: " } } },
        good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } },
      },
      { "aletha/good": "error" },
    );
    expect(messageContract(bad)).toEqual([
      'rule no-guess: message guess has no ". Fix: <the fix>" part',
      'rule no-fix-text: message empty has no ". Fix: <the fix>" part',
    ]);
  });

  it("names a rule without messages and preset rules the plugin does not define", () => {
    const bad = pluginWith(
      { silent: {}, empty: { meta: { messages: {} } } },
      { "aletha/missing": "error", "no-var": "error", "other/silent": "error" },
    );
    expect(messageContract(bad)).toEqual([
      "rule silent: no meta.messages; every report needs a message that names its fix",
      "rule empty: no meta.messages; every report needs a message that names its fix",
      "configs.node: aletha/missing is not a rule of the plugin",
      "configs.node: no-var is not a rule of the plugin",
      "configs.node: other/silent is not a rule of the plugin",
    ]);
  });

  it("names a preset that does not register the plugin", () => {
    const bad: ContractPlugin = {
      rules: { good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } } },
      configs: { node: { plugins: { aletha: {} }, rules: { "aletha/good": "error" } } },
    };
    expect(messageContract(bad)).toEqual([
      "configs.node: does not register the plugin",
      "configs.node: aletha/good is not a rule of the plugin",
    ]);
  });

  it("checks every preset: names a second preset's rule the plugin lacks", () => {
    const bad = pluginWith(
      { good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } } },
      { "aletha/good": "error" },
      { react: { "aletha/good": "error", "aletha/missing": "error" } },
    );
    expect(messageContract(bad)).toEqual([
      "configs.react: aletha/missing is not a rule of the plugin",
    ]);
  });

  it("checks every preset: names a second preset that does not register the plugin", () => {
    const good = { meta: { messages: { ok: "Bad. Fix: do the right thing." } } };
    const bad = pluginWith({ good }, { "aletha/good": "error" });
    bad.configs.react = { plugins: { aletha: {} }, rules: { "aletha/good": "error" } };
    expect(messageContract(bad)).toEqual([
      "configs.react: does not register the plugin",
      "configs.react: aletha/good is not a rule of the plugin",
    ]);
  });
});
