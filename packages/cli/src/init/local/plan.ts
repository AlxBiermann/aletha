import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  CORRECTIONS_PATH,
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  RATCHET_IGNORED_FOLDERS,
  localGateConfig,
  localPolicy,
  parseGateConfig,
  parsePolicy,
  ratchetEslintConfig,
} from "@aletha/core";
import { GENERATOR } from "../../verify-skill/index.ts";
import type { InitInputs } from "../setup/inputs.ts";
import { planFile, planSkill, readerRefusals } from "../setup/plan.ts";
import type { Action, Planned } from "../setup/plan.ts";
import { PLUGIN, POLICY_PATH } from "../setup/render.ts";

/** The local folder's plan: nothing is written while `problems` holds a line. */
export interface LocalPlan {
  readonly actions: readonly Action[];
  /** Whether to include TypeScript when installing the ratchet; null without a ratchet. */
  readonly typescript: boolean | null;
  /** One `<path>: <problem and fix>` line each, the path relative to the local folder. */
  readonly problems: readonly string[];
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * A package.json can be just for tooling. Stop at the first file the generated ESLint config
 * would judge, without following symlinks or walking dependency and output folders.
 */
function hasSource(root: string, typescript: boolean): boolean {
  const source = typescript ? /\.(?:[cm]?[jt]s|[jt]sx)$/ : /\.(?:[cm]?js|jsx)$/;
  function visit(dir: string): boolean {
    return readdirSync(dir, { withFileTypes: true }).some((entry) => {
      const { name } = entry;
      if (!entry.isDirectory()) return entry.isFile() && source.test(name);
      if (name === ".git" || (dir === root && name === ".aletha")) return false;
      return !RATCHET_IGNORED_FOLDERS.includes(name) && visit(join(dir, name));
    });
  }
  return visit(root);
}

/**
 * Plans every path `init --local` writes below the local folder `folder`, in the order of the
 * report, with `init`'s rules: the skills, the policy for `base`, the gate and ESLint configs and the
 * empty correction queue. A policy and a gate config the product's reader accepts are kept as they
 * are; one it refuses stops the run. Writes nothing.
 */
export function planLocal(
  folder: string,
  inputs: InitInputs,
  base: string,
  root: string,
): LocalPlan {
  const { cli, javascript } = inputs;
  const ratchet = javascript !== null && hasSource(root, javascript.typescript) ? javascript : null;
  const typescript = ratchet?.typescript ?? null;
  const scripts = javascript === null ? {} : { scripts: javascript.scripts };
  const fix = (what: string) =>
    `correct the file in the local folder (${what}) or move it away, then run again`;
  const planned: Planned[] = [
    planSkill(folder, GENERATOR),
    planSkill(folder, "groom-task"),
    planSkill(folder, "work-task"),
    planSkill(folder, "review-task"),
    planFile(folder, {
      path: POLICY_PATH,
      render: () => json(localPolicy({ base })),
      refusals: (text) =>
        readerRefusals(text, parsePolicy, fix(`\`${cli} policy check\` names each key`)),
    }),
    planFile(folder, {
      path: GATE_CONFIG_PATH,
      render: () => json(localGateConfig({ cli, typescript, ...scripts })),
      refusals: (text) => readerRefusals(text, parseGateConfig, fix("each key named above")),
    }),
    ...(ratchet === null
      ? []
      : [
          planFile(folder, {
            path: RATCHET_ESLINT_CONFIG_PATH,
            render: () =>
              ratchetEslintConfig({
                presets: ratchet.presets,
                typescript: ratchet.typescript,
                plugin: PLUGIN,
              }),
          }),
        ]),
    planFile(folder, { path: CORRECTIONS_PATH, render: () => "" }),
  ];
  return {
    typescript,
    actions: planned.flatMap((item) => ("action" in item ? [item.action] : [])),
    problems: planned.flatMap((item) => ("problems" in item ? item.problems : [])),
  };
}
