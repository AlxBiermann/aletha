// The ESLint plugin `trellis`: rules whose messages name the root-cause fix, and the `node`,
// `react`, `electron` and `test` presets. A preset has no `files`: the consumer's config entries
// after it scope it and designate the layers that may break its rules. Every preset registers the
// same plugin object, so they stack in one config.
import type { ESLint, Linter } from "eslint";
import packageJson from "../package.json" with { type: "json" };
import { noComments } from "./rules/no-comments.ts";
import { noFlakeWorkarounds } from "./rules/no-flake-workarounds.ts";
import { noImperativeTimers } from "./rules/no-imperative-timers.ts";
import { noUnsafeWebPreferences } from "./rules/no-unsafe-web-preferences.ts";
import { noUseEffect } from "./rules/no-use-effect.ts";

const node: Linter.Config = {
  name: "trellis/node",
  rules: {
    "trellis/no-comments": "error",
    "trellis/no-imperative-timers": "error",
  },
};

const react: Linter.Config = {
  name: "trellis/react",
  rules: {
    "trellis/no-use-effect": "error",
  },
};

const electron: Linter.Config = {
  name: "trellis/electron",
  rules: {
    "trellis/no-unsafe-web-preferences": "error",
  },
};

// For test files and test-runner configs: no skipped, retried or sleeping tests, no timers.
const test: Linter.Config = {
  name: "trellis/test",
  rules: {
    "trellis/no-flake-workarounds": "error",
    "trellis/no-imperative-timers": "error",
  },
};

const plugin = {
  meta: { name: packageJson.name, version: packageJson.version },
  rules: {
    "no-comments": noComments,
    "no-flake-workarounds": noFlakeWorkarounds,
    "no-imperative-timers": noImperativeTimers,
    "no-unsafe-web-preferences": noUnsafeWebPreferences,
    "no-use-effect": noUseEffect,
  },
  configs: { node, react, electron, test },
} satisfies ESLint.Plugin;

// Each preset registers the plugin that holds it under the prefix its rule ids use.
for (const preset of [node, react, electron, test]) preset.plugins = { trellis: plugin };

export default plugin;
