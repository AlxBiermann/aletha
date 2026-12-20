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
import { dispatches, type DispatchObserver } from "./usage.ts";

const providers: Record<NonNullable<Policy["decisionModel"]>["provider"], Provider> = {
  local,
  typesafe,
};

type Questions = Omit<DecisionRequest, "model">;
type DecisionModel = NonNullable<Policy["decisionModel"]>;
type Decide = (
  policy: Policy,
  env: NodeJS.ProcessEnv,
  request: Questions,
  fetcher?: typeof fetch,
) => Promise<DecisionResult | { skipped: string }>;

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

/** The checked model and its provider's target, or why `decide` skips; throws `PolicyError`. */
function resolved(policy: Policy, env: NodeJS.ProcessEnv) {
  if (policy.decisionModel === undefined) return { skipped: "not configured" };
  const { decisionModel } = parsePolicy(policy);
  if (!decisionModel) return { skipped: "not configured" };
  const target = providers[decisionModel.provider](decisionModel, env);
  if (!target) return { skipped: "no access" };
  return { decisionModel, target };
}

const failed = (error: unknown) => ({
  skipped: error instanceof PolicyError ? "invalid policy" : "unavailable",
});

/**
 * Whether `decide` would send for `policy` in `env`, by its own steps, without sending: the
 * provider of the checked policy, or the reason it would skip (`not configured`, `invalid
 * policy`, `no access`). Never a client, URL, header or credential, and no accounting event.
 */
export function decisionAccess(
  policy: Policy,
  env: NodeJS.ProcessEnv,
): { readonly provider: DecisionModel["provider"] } | { readonly skipped: string } {
  try {
    const access = resolved(policy, env);
    return access.skipped === undefined
      ? { provider: access.decisionModel.provider }
      : { skipped: access.skipped };
  } catch (error) {
    return failed(error);
  }
}

/**
 * `decide` with an observer for accounting. It hears of each POST that left once, with the
 * usage the reply reported or as unknown, never of a skip before one, and cannot change advice.
 */
export function decider(observer?: DispatchObserver): Decide {
  return async (policy, env, request, fetcher) => {
    try {
      const access = resolved(policy, env);
      if (access.skipped !== undefined) return { skipped: access.skipped };
      const { decisionModel, target } = access;
      const wire = requestFor(decisionModel.model, request);
      if (!wire) return { skipped: "invalid request" };
      return await systemOne({
        target,
        request: wire,
        fetcher: fetcher ?? globalThis.fetch,
        usage:
          observer &&
          dispatches(decisionModel.provider, observer, { headers: target.headers, request: wire }),
      });
    } catch (error) {
      return failed(error);
    }
  };
}

/** Optional advice only. Configuration, access, transport and reply failures never carry raw text. */
export const decide: Decide = decider();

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
