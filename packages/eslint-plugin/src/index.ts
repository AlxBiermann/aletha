// The ESLint plugin `trellis`: rules whose messages name the root-cause fix, and the `node` preset.
import type { ESLint, Linter } from "eslint";
import packageJson from "../package.json" with { type: "json" };
import { noComments } from "./rules/no-comments.ts";
import { noImperativeTimers } from "./rules/no-imperative-timers.ts";

const node: Linter.Config = {
  name: "trellis/node",
  rules: {
    "trellis/no-comments": "error",
    "trellis/no-imperative-timers": "error",
  },
};

const plugin = {
  meta: { name: packageJson.name, version: packageJson.version },
  rules: {
    "no-comments": noComments,
    "no-imperative-timers": noImperativeTimers,
  },
  configs: { node },
} satisfies ESLint.Plugin;

// The preset registers the plugin that holds it under the prefix its rule ids use.
node.plugins = { trellis: plugin };

export default plugin;
