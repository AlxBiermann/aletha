import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import plugin from "./index.ts";
import { messageContract } from "./message-contract.ts";

describe("plugin", () => {
  it("names itself after its package", () => {
    expect(plugin.meta).toEqual({ name: "@trellis/eslint-plugin", version: packageJson.version });
  });

  it("the node preset registers the plugin as trellis and turns its rule on", () => {
    expect(plugin.configs.node.name).toBe("trellis/node");
    expect(plugin.configs.node.plugins).toEqual({ trellis: plugin });
    expect(plugin.configs.node.rules).toEqual({ "trellis/no-imperative-timers": "error" });
    expect(plugin.configs.node.files).toBeUndefined();
    expect(plugin.configs.node.ignores).toBeUndefined();
  });
});

describe("message contract", () => {
  it("holds for the real plugin", () => {
    expect(messageContract(plugin)).toEqual([]);
  });

  it("names a rule and message id whose message lacks a fix", () => {
    const bad = {
      rules: {
        "no-guess": { meta: { messages: { guess: "Do not guess." } } },
        "no-fix-text": { meta: { messages: { empty: "Bad. Fix: " } } },
        good: { meta: { messages: { ok: "Bad. Fix: do the right thing." } } },
      },
      configs: { node: { rules: { "trellis/good": "error" } } },
    };
    expect(messageContract(bad)).toEqual([
      'rule no-guess: message guess has no ". Fix: <the fix>" part',
      'rule no-fix-text: message empty has no ". Fix: <the fix>" part',
    ]);
  });

  it("names a rule without messages and preset rules the plugin does not define", () => {
    const bad = {
      rules: { silent: {}, empty: { meta: { messages: {} } } },
      configs: { node: { rules: { "trellis/missing": "error", "no-var": "error" } } },
    };
    expect(messageContract(bad)).toEqual([
      "rule silent: no meta.messages; every report needs a message that names its fix",
      "rule empty: no meta.messages; every report needs a message that names its fix",
      "configs.node: trellis/missing is not a rule of the plugin",
      "configs.node: no-var is not a rule of the plugin",
    ]);
  });
});
