import { STOP_HOOK_HARNESSES, localGateConfig, userHookCommands } from "@aletha/core";
import type { StopHookHarness } from "@aletha/core";
import { inspect, subfolders } from "../setup/files.ts";
import type { InitInputs } from "../setup/inputs.ts";
import { GENERATOR_PATH } from "../setup/plan.ts";
import { SKILLS, VERIFY_SKILL } from "../setup/steps.ts";

/** One step: its first line, then the lines printed below it as they are. */
type Step = readonly [string, ...string[]];

/** What the user-level wiring of a run leaves to the next steps. */
export interface UserSteps {
  /** The harnesses whose user-level hooks file and pointer skill the run wrote or kept. */
  readonly wired: readonly StopHookHarness[];
  /** Per wired harness with a sandbox that confines writes: how to allow the local folders. */
  readonly sandbox: readonly string[];
}

/** `path` as one word of a POSIX shell command: bare when the shell reads it so, else quoted. */
function word(path: string): string {
  return /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

function baselineStep({ cli, javascript }: InitInputs, folder: string): Step[] {
  if (inspect(folder, ".aletha/baseline.json").kind !== "absent") return [];
  const { install, init } = localGateConfig.ratchetSetup(
    cli,
    javascript?.typescript ?? false,
    folder,
  );
  return [
    [
      "From the work tree, install the linter in the local folder, then create the local baseline:",
      install,
      init,
    ],
  ];
}

/** The commands for the user-level hooks of each harness the run did not wire; none when all were. */
function hooksStep(cli: string, wired: readonly StopHookHarness[]): Step[] {
  const unwired = STOP_HOOK_HARNESSES.filter((harness) => !wired.includes(harness));
  const [first, ...rest] = unwired.flatMap((harness) =>
    userHookCommands(harness, cli).map((command) => `${harness}: ${command}`),
  );
  if (first === undefined) return [];
  return [
    [
      "For a harness not wired here, add the hooks to its user-level hooks by hand, or run again with --harness naming it; with --local they gate only a repository that has a local folder:",
      first,
      ...rest,
    ],
  ];
}

/** How a wired harness's sandbox lets the agent write the local folders. */
function sandboxStep(sandbox: readonly string[]): Step[] {
  const [first, ...rest] = sandbox;
  if (first === undefined) return [];
  return [
    [
      "If you run a harness in its sandbox, let it write the local folders: aletha evidence run and aletha task write there:",
      first,
      ...rest,
    ],
  ];
}

/**
 * Codex runs a new or changed hook only after the user trusted it
 * (https://learn.chatgpt.com/docs/hooks, "Review and trust hooks", read on 2026-12-09).
 */
function trustStep(wired: readonly StopHookHarness[]): Step[] {
  if (!wired.includes("codex")) return [];
  return [
    [
      "Codex runs a new user hook only once you trust it: open /hooks in Codex and trust the Aletha stop hook.",
    ],
  ];
}

/** The `verify-<app>` skill is the generator's to write, into the local folder. */
function verifyStep(cli: string, folder: string): Step {
  const skills = `${word(folder)}/${SKILLS}`;
  const [skill] = subfolders(folder, SKILLS).filter((name) => VERIFY_SKILL.test(name));
  const lint = `${cli} verify lint ${skills}/${skill ?? "verify-<app>"} --require-verified`;
  if (skill !== undefined)
    return [`Check that ${skills}/${skill} has a recorded passing run:`, lint];
  return [
    `Run the skill at ${word(folder)}/${GENERATOR_PATH}/SKILL.md in your harness: it writes ${skills}/verify-<app> and drives the app once. Then check the result:`,
    lint,
  ];
}

/**
 * The numbered lines after `next:` of `init --local`: the first baseline, the hook commands
 * of each harness that was not wired, the sandbox settings and the
 * trust of a wired one, the verify skill, the gate.
 */
export function localNextSteps(inputs: InitInputs, folder: string, user: UserSteps): string[] {
  const { cli } = inputs;
  const steps: Step[] = [
    ...baselineStep(inputs, folder),
    ...hooksStep(cli, user.wired),
    ...sandboxStep(user.sandbox),
    ...trustStep(user.wired),
    verifyStep(cli, folder),
    [
      "Run the gate in the work tree. Until the verify skill exists, feature-map is red, with its fix:",
      `${cli} gate run`,
    ],
  ];
  return steps.flatMap(([first, ...rest], index) => [
    `${String(index + 1)}. ${first}`,
    ...rest.map((line) => `   ${line}`),
  ]);
}
