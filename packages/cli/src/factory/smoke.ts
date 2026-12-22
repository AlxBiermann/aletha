// `aletha factory smoke`: what the post-merge run measures on the main line, in the job without a
// token: the gate's exec phase and every verified feature, a red one twice
// (F-2; docs/architecture/factory.md, "The post-merge run").
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  GATE_CONFIG_PATH,
  checkPhase,
  driveStep,
  gateStep,
  parseSmokeResult,
  smokeVerdict,
} from "@aletha/core";
import type { SmokeOutcome, SmokeResult } from "@aletha/core";
import { GateRefusal, readGateConfig, runGate } from "../gate/index.ts";
import { driveOnce, runEnvironment, verifiedFeatures } from "../verify-skill/index.ts";
import { FactoryFailure, headCommit, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";

/** Seconds for all steps: with checkout and install they have to fit into the job's 6 minutes. */
export const SMOKE_SECONDS = 240;

export interface SmokeOptions {
  readonly results: string;
  readonly seconds?: number | undefined;
}

/** One thing to measure within `seconds`; `unmeasured` when it could not start or was killed. */
export interface SmokeStep {
  readonly id: string;
  readonly run: (seconds: number) => Promise<SmokeOutcome>;
}

/** `read()`; a gate that refuses its config or its run ends the command, it is no red result. */
async function withGate<T>(read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    throw new FactoryFailure("factory smoke: the gate refused:", error.message);
  }
}

async function runCheck(
  { cwd, env }: FactoryContext,
  id: string,
  seconds: number,
): Promise<SmokeOutcome> {
  const options = { cwd, env: runEnvironment(env), only: [id], budgetSeconds: seconds };
  const { report, green, unjudged } = await withGate(() => runGate(undefined, options));
  console.log(report);
  if (green) return "pass";
  return unjudged === true ? "unmeasured" : "fail";
}

/** The gate's checks that only a run of the code can judge, in file order. */
async function execChecks(cwd: string): Promise<string[]> {
  if (!existsSync(resolve(cwd, GATE_CONFIG_PATH))) return [];
  const { checks } = await withGate(() => readGateConfig(GATE_CONFIG_PATH, cwd));
  return checks.filter((check) => checkPhase(check) === "exec").map(({ id }) => id);
}

/** The steps this repository has, and what is missing in words. */
async function smokeSteps(context: FactoryContext): Promise<SmokeStep[]> {
  const { cwd, log } = context;
  const checks = await execChecks(cwd);
  const steps: SmokeStep[] = checks.map((id) => ({
    id: gateStep(id),
    run: (seconds) => runCheck(context, id, seconds),
  }));
  if (checks.length === 0) {
    log(`no check of the phase exec in ${GATE_CONFIG_PATH}: only the features guard the main line`);
  }
  const verified = verifiedFeatures(cwd);
  if ("refusal" in verified) throw new FactoryFailure(`factory smoke: ${verified.refusal}`);
  if (verified.features.length === 0) {
    log("no verified feature: only the checks guard the main line");
  }
  for (const feature of verified.features) {
    steps.push({ id: driveStep(feature), run: (seconds) => driveOnce(cwd, feature, seconds) });
  }
  return steps;
}

/**
 * Runs `steps` one after the other, a red one once more, until `deadline`. A step without time
 * left, or red only because its time ran out, is `unmeasured`.
 */
async function measure(
  steps: readonly SmokeStep[],
  deadline: number,
  now: () => Date,
): Promise<Pick<SmokeResult, "steps" | "redSince">> {
  let redSince: string | null = null;
  const once = async (step: SmokeStep): Promise<SmokeOutcome> => {
    const started = now().getTime();
    const seconds = Math.floor((deadline - started) / 1000);
    if (seconds < 1) return "unmeasured";
    const outcome = await step.run(seconds);
    if (outcome !== "fail") return outcome;
    // A step that got `seconds` and used them was cut off.
    if (now().getTime() - started >= seconds * 1000) return "unmeasured";
    redSince ??= now().toISOString();
    return "fail";
  };
  const measured: SmokeResult["steps"] = [];
  for (const step of steps) {
    const first = await once(step);
    measured.push({ id: step.id, runs: first === "fail" ? [first, await once(step)] : [first] });
  }
  return { steps: measured, redSince };
}

/**
 * Measures the commit of the checkout and writes the result file. Exit 1 when a step failed twice or
 * nothing could be measured, so that the job shows it too.
 */
export async function runSmoke(
  { results, seconds = SMOKE_SECONDS }: SmokeOptions,
  context: FactoryContext,
  steps?: readonly SmokeStep[],
): Promise<number> {
  const { cwd, env, now, log } = context;
  const file = resolve(cwd, results);
  // A run that is cut off leaves no file of an earlier one.
  rmSync(file, { force: true });
  const deadline = now().getTime() + seconds * 1000;
  const commit = headCommit(cwd, env);
  const measured = await measure(steps ?? (await smokeSteps(context)), deadline, now);
  const result = parseSmokeResult({ schema: 1, run: runId(env), commit, ...measured });
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  for (const { id, runs } of result.steps) log(`${id}: ${runs.join(", then ")}`);
  const { verdict } = smokeVerdict(result);
  log(`main line at ${commit}: ${verdict}`);
  return verdict === "red" || verdict === "unmeasured" ? 1 : 0;
}
