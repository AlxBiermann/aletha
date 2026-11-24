import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import plugin from "./index.ts";
import { messageContract, type ContractPlugin } from "./message-contract.ts";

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

/** A hand-built plugin whose `node` preset, and each of `more`, registers it as `trellis`. */
function pluginWith(
  rules: ContractPlugin["rules"],
  presetRules: Record<string, unknown>,
  more: Record<string, Record<string, unknown>> = {},
): ContractPlugin {
  const built: ContractPlugin = { rules, configs: {} };
  for (const [name, presetRulesOf] of Object.entries({ node: presetRules, ...more })) {
    built.configs[name] = { plugins: { trellis: built }, rules: presetRulesOf };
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
  it("names itself after its package", () => {
    expect(plugin.meta).toEqual({ name: "@trellis/eslint-plugin", version: packageJson.version });
  });

  it("the node preset registers the plugin as trellis and turns its rules on", () => {
    expect(plugin.configs.node.name).toBe("trellis/node");
    expect(plugin.configs.node.plugins).toEqual({ trellis: plugin });
    expect(plugin.configs.node.rules).toEqual({
      "trellis/no-comments": "error",
      "trellis/no-imperative-timers": "error",
    });
    expect(plugin.configs.node.files).toBeUndefined();
    expect(plugin.configs.node.ignores).toBeUndefined();
  });

  it("the react preset registers the plugin as trellis and turns no-use-effect on", () => {
    expect(plugin.configs.react.name).toBe("trellis/react");
    expect(plugin.configs.react.plugins).toEqual({ trellis: plugin });
    expect(plugin.configs.react.rules).toEqual({ "trellis/no-use-effect": "error" });
    expect(plugin.configs.react.files).toBeUndefined();
    expect(plugin.configs.react.ignores).toBeUndefined();
  });

  it("the electron preset registers the plugin as trellis and turns no-unsafe-web-preferences on", () => {
    expect(plugin.configs.electron.name).toBe("trellis/electron");
    expect(plugin.configs.electron.plugins).toEqual({ trellis: plugin });
    expect(plugin.configs.electron.rules).toEqual({
      "trellis/no-unsafe-web-preferences": "error",
    });
    expect(plugin.configs.electron.files).toBeUndefined();
    expect(plugin.configs.electron.ignores).toBeUndefined();
  });

  it("the test preset registers the plugin as trellis and turns no-flake-workarounds and no-imperative-timers on", () => {
    expect(plugin.configs.test.name).toBe("trellis/test");
    expect(plugin.configs.test.plugins).toEqual({ trellis: plugin });
    expect(plugin.configs.test.rules).toEqual({
      "trellis/no-flake-workarounds": "error",
      "trellis/no-imperative-timers": "error",
    });
    expect(plugin.configs.test.files).toBeUndefined();
    expect(plugin.configs.test.ignores).toBeUndefined();
  });

  it("node, react, electron and test stack in one config: each preset's rule reports", () => {
    const code = [
      'import { BrowserWindow } from "electron";',
      'import { useEffect } from "react";',
      "setTimeout(run);",
      "useEffect(run);",
      "new BrowserWindow({ webPreferences: { sandbox: false } });",
      'it.skip("starts", run);',
    ].join("\n");
    const { node, react, electron, test } = plugin.configs;
    const messages = new Linter().verify(code, [node, react, electron, test], "main.js");
    expect(messages.map(({ line, ruleId }) => `${String(line)} ${String(ruleId)}`)).toEqual([
      "3 trellis/no-imperative-timers",
      "4 trellis/no-use-effect",
      "5 trellis/no-unsafe-web-preferences",
      "6 trellis/no-flake-workarounds",
    ]);
  });

  it("a second plugin object registered as trellis fails ESLint's config validation", () => {
    const copy = { ...plugin };
    const stacked = [plugin.configs.node, { plugins: { trellis: copy } }];
    expect(() => new Linter().verify("", stacked, "main.js")).toThrow(
      'Cannot redefine plugin "trellis"',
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
        "./rules/no-unsafe-web-preferences.ts",
        "./rules/no-use-effect.ts",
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
    expect(plugin.configs.node.rules?.["trellis/no-comments"]).toBe("error");
  });

  it("covers no-use-effect, which the react preset turns on as error", () => {
    expect(plugin.rules["no-use-effect"].meta?.messages).toHaveProperty("effect");
    expect(plugin.configs.react.rules?.["trellis/no-use-effect"]).toBe("error");
  });

  it("covers no-flake-workarounds, which the test preset turns on as error", () => {
    expect(plugin.rules["no-flake-workarounds"].meta?.messages).toEqual({
      skipped: expect.stringContaining(". Fix: ") as string,
      retried: expect.stringContaining(". Fix: ") as string,
      slept: expect.stringContaining(". Fix: ") as string,
    });
    expect(plugin.configs.test.rules?.["trellis/no-flake-workarounds"]).toBe("error");
  });

  it("covers no-unsafe-web-preferences, which the electron preset turns on as error", () => {
    expect(plugin.rules["no-unsafe-web-preferences"].meta?.messages).toHaveProperty("unsafe");
    expect(plugin.configs.electron.rules?.["trellis/no-unsafe-web-preferences"]).toBe("error");
  });

  it("names a rule and message id whose message lacks a fix", () => {
    const bad = pluginWith(
      {
        "no-guess": { meta: { messages: { guess: "Do not guess." } } },
        "no-fix-text": { meta: { messages: { empty: "Bad. Fix: " } } },
        good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } },
      },
      { "trellis/good": "error" },
    );
    expect(messageContract(bad)).toEqual([
      'rule no-guess: message guess has no ". Fix: <the fix>" part',
      'rule no-fix-text: message empty has no ". Fix: <the fix>" part',
    ]);
  });

  it("names a rule without messages and preset rules the plugin does not define", () => {
    const bad = pluginWith(
      { silent: {}, empty: { meta: { messages: {} } } },
      { "trellis/missing": "error", "no-var": "error", "other/silent": "error" },
    );
    expect(messageContract(bad)).toEqual([
      "rule silent: no meta.messages; every report needs a message that names its fix",
      "rule empty: no meta.messages; every report needs a message that names its fix",
      "configs.node: trellis/missing is not a rule of the plugin",
      "configs.node: no-var is not a rule of the plugin",
      "configs.node: other/silent is not a rule of the plugin",
    ]);
  });

  it("names a preset that does not register the plugin", () => {
    const bad: ContractPlugin = {
      rules: { good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } } },
      configs: { node: { plugins: { trellis: {} }, rules: { "trellis/good": "error" } } },
    };
    expect(messageContract(bad)).toEqual([
      "configs.node: does not register the plugin",
      "configs.node: trellis/good is not a rule of the plugin",
    ]);
  });

  it("checks every preset: names a second preset's rule the plugin lacks", () => {
    const bad = pluginWith(
      { good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } } },
      { "trellis/good": "error" },
      { react: { "trellis/good": "error", "trellis/missing": "error" } },
    );
    expect(messageContract(bad)).toEqual([
      "configs.react: trellis/missing is not a rule of the plugin",
    ]);
  });

  it("checks every preset: names a second preset that does not register the plugin", () => {
    const good = { meta: { messages: { ok: "Bad. Fix: do the right thing." } } };
    const bad = pluginWith({ good }, { "trellis/good": "error" });
    bad.configs.react = { plugins: { trellis: {} }, rules: { "trellis/good": "error" } };
    expect(messageContract(bad)).toEqual([
      "configs.react: does not register the plugin",
      "configs.react: trellis/good is not a rule of the plugin",
    ]);
  });
});
