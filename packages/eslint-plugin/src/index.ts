// The ESLint plugin `trellis`: rules whose messages name the root-cause fix, and the `node` and
// `react` presets. A preset has no `files`: the consumer's config entries after it scope it and
// designate the layers that may break its rules.
import type { ESLint, Linter } from "eslint";
import packageJson from "../package.json" with { type: "json" };
import { noComments } from "./rules/no-comments.ts";
import { noImperativeTimers } from "./rules/no-imperative-timers.ts";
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

const plugin = {
  meta: { name: packageJson.name, version: packageJson.version },
  rules: {
    "no-comments": noComments,
    "no-imperative-timers": noImperativeTimers,
    "no-use-effect": noUseEffect,
  },
  configs: { node, react },
} satisfies ESLint.Plugin;

// Each preset registers the plugin that holds it under the prefix its rule ids use.
for (const preset of [node, react]) preset.plugins = { trellis: plugin };

export default plugin;
