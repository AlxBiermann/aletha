import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  InitHookError,
  STOP_HOOK_HARNESSES,
  hasEditHook,
  onOneLine,
  planUserHook,
} from "@aletha/core";
import type { StopHookHarness } from "@aletha/core";
import { applyPlan } from "../setup/apply.ts";
import { inspect } from "../setup/files.ts";
import type { Entry } from "../setup/files.ts";
import type { Action } from "../setup/plan.ts";
import { pointerSkill } from "./pointer.ts";

// The user-level files `aletha init --local` wires (docs/architecture/local-mode.md, "Hooks" and
// "Skills"): each harness's own hooks file and skills folder, read on its documentation page on
// 2026-12-09. They lie outside the repository and outside the local folder.

/** A user-level path: `path` (relative, `/`-separated) below the folder `root`, whose way is checked. */
interface Spot {
  readonly root: string;
  readonly path: string;
}

/** Where a harness keeps its user-level files. */
interface UserFiles {
  /** The folder whose presence makes the harness one `init --local` wires by default. */
  readonly config: string;
  readonly hooks: Spot;
  /** The pointer skill's folder, `aletha-local`, in the harness's user-level skills folder. */
  readonly skill: Spot;
}

/** The pointer skill's folder name. */
const POINTER = "aletha-local";

/**
 * A folder an environment variable names (`name`), else `fallback` below `home`: the variable's
 * folder is the root of the paths below it, and the home folder that of the fallback's.
 */
function base(env: NodeJS.ProcessEnv, name: string, home: string, fallback: string) {
  const value = env[name];
  if (value === undefined || value === "") {
    return { root: home, prefix: `${fallback}/`, folder: join(home, fallback) };
  }
  return { root: value, prefix: "", folder: value };
}

/**
 * The user-level files of `harness` for the environment `env` and the home folder `home`:
 *
 * - Claude Code: `<config>/settings.json` and `<config>/skills/`, `<config>` being
 *   `CLAUDE_CONFIG_DIR` or `~/.claude` (https://code.claude.com/docs/en/hooks, "Hook locations";
 *   https://code.claude.com/docs/en/skills, "Where skills live"; env-vars, `CLAUDE_CONFIG_DIR`).
 * - Cursor: `~/.cursor/hooks.json` and `~/.cursor/skills/`
 *   (https://docs.grok.com/build/agents-window/hooks, "Configuration";
 *   https://cursor.com/docs/skills, "Skill directories").
 * - Codex: `$CODEX_HOME/hooks.json`, else `~/.codex/hooks.json`, and `$HOME/.agents/skills/`
 *   (https://learn.chatgpt.com/docs/hooks, "Where Codex looks for hooks";
 *   https://learn.chatgpt.com/docs/build-skills, "Where Codex loads local skills").
 * - omp: `<agentDir>/hooks/pre/aletha-local.ts` and `<agentDir>/skills/`, `<agentDir>` being
 *   `PI_CODING_AGENT_DIR` or `~/.omp/agent` (`omp://hooks.md`, "Native discovery location";
 *   `omp://skills.md`; `omp://config-usage.md`, "Canonical roots"). A named omp profile is not
 *   followed.
 */
function userFiles(harness: StopHookHarness, env: NodeJS.ProcessEnv, home: string): UserFiles {
  if (harness === "claude") {
    const { root, prefix, folder } = base(env, "CLAUDE_CONFIG_DIR", home, ".claude");
    return {
      config: folder,
      hooks: { root, path: `${prefix}settings.json` },
      skill: { root, path: `${prefix}skills/${POINTER}` },
    };
  }
  if (harness === "cursor") {
    return {
      config: join(home, ".cursor"),
      hooks: { root: home, path: ".cursor/hooks.json" },
      skill: { root: home, path: `.cursor/skills/${POINTER}` },
    };
  }
  if (harness === "codex") {
    const { root, prefix, folder } = base(env, "CODEX_HOME", home, ".codex");
    return {
      config: folder,
      hooks: { root, path: `${prefix}hooks.json` },
      skill: { root: home, path: `.agents/skills/${POINTER}` },
    };
  }
  const { root, prefix, folder } = base(env, "PI_CODING_AGENT_DIR", home, ".omp/agent");
  return {
    config: folder,
    hooks: { root, path: `${prefix}hooks/pre/aletha-local.ts` },
    skill: { root, path: `${prefix}skills/${POINTER}` },
  };
}

/** The variable naming a harness's user-level folder; a relative one is refused when it is wired. */
const FOLDER_VARIABLE: Readonly<Partial<Record<StopHookHarness, string>>> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  omp: "PI_CODING_AGENT_DIR",
};

const absolute = ({ root, path }: Spot): string => join(root, path);

/** Where the user's harnesses live: the environment and the home folder. */
export interface UserSide {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
}

/** The folder variable of `harness` when it is set and not absolute; else null. */
function relativeVariable(harness: StopHookHarness, env: NodeJS.ProcessEnv): string | null {
  const name = FOLDER_VARIABLE[harness];
  const value = name === undefined ? undefined : env[name];
  if (name === undefined || value === undefined || value === "" || isAbsolute(value)) return null;
  return `${name} must be an absolute path, got ${JSON.stringify(value)}`;
}

/**
 * The harnesses `init --local` wires: those `--harness` named (`named`), else those whose
 * user-level folder exists, and those whose folder variable is relative, so `planUser` refuses it
 * whatever the working directory.
 */
export function userHarnesses(
  named: readonly StopHookHarness[] | null,
  { env, home }: UserSide,
): StopHookHarness[] {
  if (named !== null) return [...named];
  return STOP_HOOK_HARNESSES.filter(
    (harness) =>
      relativeVariable(harness, env) !== null || existsSync(userFiles(harness, env, home).config),
  );
}

/** A user-level path of the plan: the action, relative to `root`, shown by its absolute path. */
export interface UserItem {
  readonly root: string;
  readonly shown: string;
  readonly action: Action;
}

/** The user-level plan: nothing is written while `problems` holds a line. */
export interface UserPlan {
  readonly items: readonly UserItem[];
  /** One `<absolute path>: <problem and fix>` line each. */
  readonly problems: readonly string[];
  /** One `hooks:` line per wired harness, as `aletha init` prints them. */
  readonly lines: readonly string[];
}

type Planned = { readonly item: UserItem } | { readonly problems: readonly string[] };

/** The refusal of an entry that is neither absent nor what is planned there (`want`). */
function refusal(shown: string, entry: Entry, want: string): Planned {
  if (entry.kind === "blocked") return { problems: [`${shown}: ${entry.problem}`] };
  if (entry.kind === "link") {
    return {
      problems: [
        `${shown}: is a symlink to ${onOneLine(entry.target)}: init --local writes only below real folders and into regular files; put the ${want} itself there`,
      ],
    };
  }
  const found = entry.kind === "folder" ? "a folder" : "a file";
  return { problems: [`${shown}: is ${found} where the ${want} is needed: move it away`] };
}

/** The action for the file at `path` below `root` whose text is to be `content` (`existing`: its present text). */
function fileAction(
  { root, path }: Spot,
  shown: string,
  existing: string | null,
  content: string,
): Planned {
  if (existing === null) {
    return {
      item: {
        root,
        shown,
        action: { path, change: "created", write: { kind: "file", text: content } },
      },
    };
  }
  if (content === existing) return { item: { root, shown, action: { path, change: "kept" } } };
  const write = { kind: "replace", text: content } as const;
  return { item: { root, shown, action: { path, change: "updated", write } } };
}

/** The hooks file of `harness`: created, merged with what is there (`updated`, `kept`), or refused. */
function planHooksFile(harness: StopHookHarness, spot: Spot, cli: string): Planned {
  const shown = absolute(spot);
  const entry = inspect(spot.root, spot.path);
  if (entry.kind !== "absent" && entry.kind !== "file") return refusal(shown, entry, "hooks file");
  const existing = entry.kind === "file" ? entry.text : null;
  try {
    return fileAction(spot, shown, existing, planUserHook({ harness, cli, path: shown, existing }));
  } catch (error) {
    if (!(error instanceof InitHookError)) throw error;
    return { problems: error.issues.map(onOneLine) };
  }
}

/**
 * The pointer skill's folder with its `SKILL.md`: created, `kept` when the file says what this run
 * writes, else replaced (`updated`), a hand-edited one too, as after a run with another CLI line;
 * reported by the folder's path.
 */
function planSkill(spot: Spot, cli: string): Planned {
  const shown = absolute(spot);
  const folder = inspect(spot.root, spot.path);
  if (folder.kind !== "absent" && folder.kind !== "folder") {
    return refusal(shown, folder, "skill's folder");
  }
  const file = { root: spot.root, path: `${spot.path}/SKILL.md` };
  const entry = folder.kind === "absent" ? folder : inspect(file.root, file.path);
  if (entry.kind !== "absent" && entry.kind !== "file") {
    return refusal(absolute(file), entry, "skill file");
  }
  return fileAction(file, shown, entry.kind === "file" ? entry.text : null, pointerSkill(cli));
}

/** The `hooks:` line of a wired harness. */
function hookLine(harness: StopHookHarness, path: string): string {
  if (hasEditHook(harness)) return `hooks: ${harness}: stop and edit hook in ${path}`;
  return `hooks: ${harness}: stop hook in ${path}; per-edit feedback is not wired for ${harness}`;
}

/**
 * Plans the user-level hooks file and pointer skill of every harness of `harnesses` for the CLI
 * line `cli`, in that order; reads the entries and writes nothing. A folder variable of a wired
 * harness that is not absolute, a hooks file `planUserHook` refuses, a symlink on the way and a
 * file where the skill's folder is needed are problems.
 */
export function planUser(
  harnesses: readonly StopHookHarness[],
  cli: string,
  { env, home }: UserSide,
): UserPlan {
  const relative = harnesses.flatMap((harness) => relativeVariable(harness, env) ?? []);
  if (relative.length > 0) return { items: [], problems: relative, lines: [] };
  const planned = harnesses.flatMap((harness) => {
    const files = userFiles(harness, env, home);
    return [planHooksFile(harness, files.hooks, cli), planSkill(files.skill, cli)];
  });
  return {
    items: planned.flatMap((one) => ("item" in one ? [one.item] : [])),
    problems: planned.flatMap((one) => ("problems" in one ? one.problems : [])),
    lines: harnesses.map((harness) =>
      hookLine(harness, absolute(userFiles(harness, env, home).hooks)),
    ),
  };
}

/**
 * Writes the user-level plan in its order and stops at the first write that fails: the actions
 * done, and the failure as `<absolute path>: <problem>`.
 */
export function applyUser(items: readonly UserItem[]): {
  readonly done: readonly UserItem[];
  readonly failure: string | null;
} {
  const done: UserItem[] = [];
  for (const item of items) {
    const { failure } = applyPlan(item.root, [item.action]);
    if (failure !== null) return { done, failure: `${item.root}/${failure}` };
    done.push(item);
  }
  return { done, failure: null };
}

/**
 * The sandbox settings that let a wired harness write the folder `home` (`ALETHA_HOME` or
 * `~/.aletha`), one line per wired harness whose documentation describes a sandbox that confines
 * writes to the work tree:
 *
 * - Claude Code: `sandbox.filesystem.allowWrite` in its user settings
 *   (https://code.claude.com/docs/en/sandboxing, "Configure sandboxing").
 * - Cursor: `additionalReadwritePaths` in `~/.cursor/sandbox.json`
 *   (https://docs.grok.com/build/agents-window/reference/sandbox, "File locations", "Top-level fields").
 * - Codex: `sandbox_workspace_write.writable_roots` in `config.toml` next to its user hooks file
 *   (https://learn.chatgpt.com/docs/sandboxing, "Configure defaults").
 *
 * omp's documentation describes no such sandbox.
 */
export function sandboxLines(
  harnesses: readonly StopHookHarness[],
  aletha: string,
  { env, home }: UserSide,
): string[] {
  const folder = JSON.stringify(aletha);
  return harnesses.flatMap((harness) => {
    const files = userFiles(harness, env, home);
    if (harness === "claude") {
      return [`claude: add ${folder} to sandbox.filesystem.allowWrite in ${absolute(files.hooks)}`];
    }
    if (harness === "cursor") {
      return [
        `cursor: add ${folder} to additionalReadwritePaths in ${join(files.config, "sandbox.json")}`,
      ];
    }
    if (harness === "codex") {
      return [
        `codex: add ${folder} to sandbox_workspace_write.writable_roots in ${join(files.config, "config.toml")}`,
      ];
    }
    return [];
  });
}
