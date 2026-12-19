import {
  decisionRequestSchema,
  parsePolicy,
  PolicyError,
  type DecisionRequest,
  type DecisionResult,
  type Policy,
} from "@aletha/core";
import { Command } from "commander";
import { runDoctor } from "./doctor.ts";
import { local } from "./local.ts";
import { systemOne, type Provider } from "./systemone.ts";
import { typesafe } from "./typesafe.ts";

const providers: Record<NonNullable<Policy["decisionModel"]>["provider"], Provider> = {
  local,
  typesafe,
};

type Questions = Omit<DecisionRequest, "model">;

// Adding the model must not silently overwrite an override, copy inherited text or invoke getters.
function requestFor(model: string, input: Questions): DecisionRequest | undefined {
  if (Reflect.ownKeys(input).length !== 2) return undefined;
  const state = Object.getOwnPropertyDescriptor(input, "state");
  const questions = Object.getOwnPropertyDescriptor(input, "questions");
  if (!state?.enumerable || !questions?.enumerable) return undefined;
  return decisionRequestSchema.safeParse({
    model,
    state: state.value as unknown,
    questions: questions.value as unknown,
  }).data;
}

/** Optional advice only. Configuration, access, transport and reply failures never carry raw text. */
export async function decide(
  policy: Policy,
  env: NodeJS.ProcessEnv,
  request: Questions,
  fetcher?: typeof fetch,
): Promise<DecisionResult | { skipped: string }> {
  try {
    if (policy.decisionModel === undefined) return { skipped: "not configured" };
    const { decisionModel } = parsePolicy(policy);
    if (!decisionModel) return { skipped: "not configured" };
    const target = providers[decisionModel.provider](decisionModel, env);
    if (!target) return { skipped: "no access" };
    const wire = requestFor(decisionModel.model, request);
    if (!wire) return { skipped: "invalid request" };
    return await systemOne(target, wire, fetcher ?? globalThis.fetch);
  } catch (error) {
    return { skipped: error instanceof PolicyError ? "invalid policy" : "unavailable" };
  }
}

/** Register the diagnostic without looking up policy or access until the action runs. */
export function decideCommand(): Command {
  const command = new Command("decide").description("inspect the optional decision model");
  command
    .command("doctor")
    .description("test access with one fixed question, without sending repository content")
    .action(async () => {
      process.exitCode = await runDoctor(decide);
    });
  return command;
}
