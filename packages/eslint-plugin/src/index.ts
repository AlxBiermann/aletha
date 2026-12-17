// The ESLint plugin `aletha`: rules whose messages name the root-cause fix, and the `node`,
// `react`, `electron`, `angular`, `vue`, `solid` and `test` presets. A preset has no `files`: the
// consumer's config entries after it scope it and designate the layers that may break its rules.
// Every preset registers the same plugin object, so they stack in one config.
import type { ESLint, Linter } from "eslint";
import packageJson from "../package.json" with { type: "json" };
import { noComments } from "./rules/no-comments.ts";
import { noDerivedCreateEffect } from "./rules/no-derived-create-effect.ts";
import { noDerivedStateEffect } from "./rules/no-derived-state-effect.ts";
import { noDerivedWatch } from "./rules/no-derived-watch.ts";
import { noFlakeWorkarounds } from "./rules/no-flake-workarounds.ts";
import { noImperativeTimers } from "./rules/no-imperative-timers.ts";
import { noSwallowedCatch } from "./rules/no-swallowed-catch.ts";
import { noUnmanagedSubscribe } from "./rules/no-unmanaged-subscribe.ts";
import { noUnsafeWebPreferences } from "./rules/no-unsafe-web-preferences.ts";
import { noUseEffect } from "./rules/no-use-effect.ts";

const node: Linter.Config = {
  name: "aletha/node",
  rules: {
    "aletha/no-comments": "error",
    "aletha/no-imperative-timers": "error",
    "aletha/no-swallowed-catch": "error",
  },
};

const react: Linter.Config = {
  name: "aletha/react",
  rules: {
    "aletha/no-use-effect": "error",
  },
};

const electron: Linter.Config = {
  name: "aletha/electron",
  rules: {
    "aletha/no-unsafe-web-preferences": "error",
  },
};

const angular: Linter.Config = {
  name: "aletha/angular",
  rules: {
    "aletha/no-derived-state-effect": "error",
    "aletha/no-unmanaged-subscribe": "error",
  },
};

const vue: Linter.Config = {
  name: "aletha/vue",
  rules: {
    "aletha/no-derived-watch": "error",
  },
};

const solid: Linter.Config = {
  name: "aletha/solid",
  rules: {
    "aletha/no-derived-create-effect": "error",
  },
};

// For test files and test-runner configs: no skipped, retried or sleeping tests, no timers.
const test: Linter.Config = {
  name: "aletha/test",
  rules: {
    "aletha/no-flake-workarounds": "error",
    "aletha/no-imperative-timers": "error",
  },
};

/** The name the plugin is published under on npm (#652): its `meta.name`, part of ESLint's cache key. */
const NAME = "eslint-plugin-aletha";

const plugin = {
  meta: { name: NAME, version: packageJson.version },
  rules: {
    "no-comments": noComments,
    "no-derived-create-effect": noDerivedCreateEffect,
    "no-derived-state-effect": noDerivedStateEffect,
    "no-derived-watch": noDerivedWatch,
    "no-flake-workarounds": noFlakeWorkarounds,
    "no-imperative-timers": noImperativeTimers,
    "no-swallowed-catch": noSwallowedCatch,
    "no-unmanaged-subscribe": noUnmanagedSubscribe,
    "no-unsafe-web-preferences": noUnsafeWebPreferences,
    "no-use-effect": noUseEffect,
  },
  configs: { node, react, electron, angular, vue, solid, test },
} satisfies ESLint.Plugin;

// Each preset registers the plugin that holds it under the prefix its rule ids use.
for (const preset of [node, react, electron, angular, vue, solid, test]) {
  preset.plugins = { aletha: plugin };
}

export default plugin;
