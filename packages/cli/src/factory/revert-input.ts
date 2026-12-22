// What `aletha factory revert` starts from: the untrusted result file of the job that ran the merged code
// (docs/architecture/factory.md, "The post-merge run").
import { resolve } from "node:path";
import { SmokeResultError, parseSmokeResult, smokeVerdict } from "@aletha/core";
import type { SmokeVerdict } from "@aletha/core";
import { FactoryFailure, readResultFile, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { logLine } from "./remote.ts";

/** What was measured on the commit. */
export interface Measured {
  readonly verdict: SmokeVerdict;
  readonly failed: readonly string[];
  readonly redSince: Date | null;
}

/** Why the result is not this run's: another commit's, another run's or from another time. */
function foreign(
  result: ReturnType<typeof parseSmokeResult>,
  commit: string,
  { env, now }: FactoryContext,
): string | null {
  if (result.commit !== commit) return `it measured ${result.commit}, not ${commit}`;
  // A re-run of the job that acts keeps the run's id and has a later attempt.
  const [id] = runId(env).split(".");
  if (result.run.split(".")[0] !== id) return `it is of the run ${result.run}`;
  const since = result.redSince === null ? 0 : Date.parse(result.redSince);
  return since > now().getTime() ? "its red result lies in the future" : null;
}

/**
 * The result file of the job that ran the merged code. No file is "not measured"; one that is there
 * and invalid or foreign is a refusal: nothing is asked of GitHub on its word.
 */
export function readMeasured(
  { results, commit }: { readonly results: string; readonly commit: string },
  context: FactoryContext,
): Measured {
  const read = readResultFile(resolve(context.cwd, results));
  if ("problem" in read) {
    if (read.problem !== "no result file") {
      throw new FactoryFailure(`factory revert: ${read.problem}`);
    }
    return { verdict: "unmeasured", failed: [], redSince: null };
  }
  let result: ReturnType<typeof parseSmokeResult>;
  try {
    result = parseSmokeResult(read.json);
  } catch (error) {
    if (!(error instanceof SmokeResultError)) throw error;
    const lines = error.issues.slice(0, 20).map((issue) => `  ${logLine(issue)}`);
    throw new FactoryFailure("factory revert: the result file is invalid:", ...lines);
  }
  const problem = foreign(result, commit, context);
  if (problem !== null) {
    throw new FactoryFailure(`factory revert: the result file is not this run's: ${problem}`);
  }
  const redSince = result.redSince === null ? null : new Date(result.redSince);
  return { ...smokeVerdict(result), redSince };
}

/** The log of this run on GitHub; null outside of Actions. */
export function logUrl(repo: string, { env }: FactoryContext): string | null {
  const id = env.GITHUB_RUN_ID;
  if (id === undefined || !/^[1-9][0-9]*$/.test(id)) return null;
  return `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${id}`;
}
