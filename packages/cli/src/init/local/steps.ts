import { STOP_HOOK_HARNESSES, hasEditHook } from "@aletha/core";
import { subfolders } from "../setup/files.ts";
import { GENERATOR_PATH } from "../setup/plan.ts";
import { SKILLS, VERIFY_SKILL } from "../setup/steps.ts";

/** One step: its first line, then the lines printed below it as they are. */
type Step = readonly [string, ...string[]];

/** `path` as one word of a POSIX shell command: bare when the shell reads it so, else quoted. */
function word(path: string): string {
  return /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

/** `init --local` writes no hook file: the commands for each harness's user-level hooks. */
function hooksStep(cli: string): Step {
  const lines = STOP_HOOK_HARNESSES.flatMap((harness) => [
    `${harness}: ${cli} hook stop --harness ${harness} --local`,
    ...(hasEditHook(harness) ? [`${harness}: ${cli} hook edit --harness ${harness} --local`] : []),
  ]);
  return [
    "Add the hooks to the user-level hooks of your harness by hand (init --local writes no hook file); with --local they gate only a repository that has a local folder:",
    ...lines,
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
 * The numbered lines after `next:` of `init --local` for the CLI `cli` and the local folder
 * `folder`: the hook commands to add by hand, the verify skill, the gate.
 */
export function localNextSteps(cli: string, folder: string): string[] {
  const steps: Step[] = [
    hooksStep(cli),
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
