import { z } from "zod";
import { commitSchema, runSchema } from "./audit-log.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { issueLines } from "./github-snapshot.ts";

// What `aletha factory smoke` measured on one commit of the main line, as the file that travels from
// the job that ran the app to the job that may revert (docs/architecture/factory.md, "The post-merge
// run"). The first job ran merged code, so its readers treat the file as untrusted: strict, bounded,
// and no free text. Pure.

/** `unmeasured`: cut off by the time limit, or it could not start; never a reason to revert. */
const outcome = z.enum(["pass", "fail", "unmeasured"]);
export type SmokeOutcome = z.infer<typeof outcome>;

/** A step is one check of the gate's exec phase or one feature: only the same one can fail twice. */
export const gateStep = (check: string) => `gate:${check}`;
export const driveStep = (feature: string) => `drive:${feature}`;

const stepSchema = z
  .strictObject({
    id: z
      .string()
      .max(120)
      .regex(
        /^(?:gate|drive):[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "expected gate:<check> or drive:<feature>",
      ),
    /** In order; a second run only after a first that failed. */
    runs: z.array(outcome).min(1).max(2),
  })
  .refine(({ runs }) => runs.length === 1 || runs[0] === "fail", {
    path: ["runs"],
    message: "a second run follows only a failed one",
  });

const resultSchema = z
  .strictObject({
    schema: z.literal(1),
    run: runSchema,
    commit: commitSchema,
    /** When the first step failed; null when none did. */
    redSince: z.iso.datetime().nullable(),
    steps: z.array(stepSchema).max(500),
  })
  .superRefine(({ steps, redSince }, ctx) => {
    if (new Set(steps.map(({ id }) => id)).size !== steps.length) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "names a step twice" });
    }
    if (steps.some(({ runs }) => runs[0] === "fail") !== (redSince !== null)) {
      const message = "set exactly when a step failed";
      ctx.addIssue({ code: "custom", path: ["redSince"], message });
    }
  });

export type SmokeResult = z.infer<typeof resultSchema>;

/** Invalid result; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class SmokeResultError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "SmokeResultError";
    this.issues = issues;
  }
}

export function parseSmokeResult(input: unknown): SmokeResult {
  const result = resultSchema.safeParse(input);
  if (result.success) return result.data;
  throw new SmokeResultError(issueLines(result.error.issues));
}

/** `red`: a step failed twice. `flaky`: failed and passed on the same commit: neither. */
export type SmokeVerdict = "green" | "flaky" | "red" | "unmeasured";

/** The verdict of a result, and the steps that failed twice. Nothing measured is not green. */
export function smokeVerdict({ steps }: Pick<SmokeResult, "steps">): {
  readonly verdict: SmokeVerdict;
  readonly failed: readonly string[];
} {
  const failed = steps.filter(({ runs }) => runs[1] === "fail").map(({ id }) => id);
  if (failed.length > 0) return { verdict: "red", failed };
  const open = steps.some(({ runs }) => runs.at(-1) === "unmeasured");
  if (steps.length === 0 || open) return { verdict: "unmeasured", failed };
  return { verdict: steps.some(({ runs }) => runs.length > 1) ? "flaky" : "green", failed };
}

/** The commit status that keeps a commit's result, so that the next run knows it. */
export const MAIN_LINE_STATUS = "aletha/main-line";

/** A flake is no green: a later red change could be innocent, so it is a candidate too. */
const STATUS_STATES = {
  green: "success",
  flaky: "error",
  red: "failure",
  unmeasured: "error",
} as const satisfies Record<SmokeVerdict, string>;

const STATUS_WORDS: Readonly<Record<SmokeVerdict, string>> = {
  green: "the tests and the verified features pass",
  flaky: "failed and passed on the same commit",
  red: "failed twice",
  unmeasured: "not measured",
};

/** The body of `POST /repos/{owner}/{repo}/statuses/{sha}` for a verdict. */
export const mainLineStatus = (verdict: SmokeVerdict) => ({
  context: MAIN_LINE_STATUS,
  state: STATUS_STATES[verdict],
  description: STATUS_WORDS[verdict],
});

const statusSchema = z.object({
  statuses: z.array(
    z.object({ context: z.string(), state: z.string(), description: z.string().nullish() }),
  ),
});

/** What the runs of one commit said together; `unknown`: none measured it. */
export type MainLineState = "green" | "red" | "flaky" | "unknown";

/** What `GET /repos/{owner}/{repo}/commits/{sha}/status` says about the main line at that commit. */
export function parseMainLineState(json: unknown): MainLineState {
  const result = statusSchema.safeParse(json);
  if (!result.success) throw new GithubResponseError(issueLines(result.error.issues));
  const own = result.data.statuses.find(({ context }) => context === MAIN_LINE_STATUS);
  if (own?.state === "success") return "green";
  if (own?.state === "failure") return "red";
  return own?.description === STATUS_WORDS.flaky ? "flaky" : "unknown";
}

/**
 * The verdict on a commit with a run's `verdict` added to what was recorded `before`: a green and a red
 * run of the same commit are a flake, which stays one, and a run that measured nothing takes nothing
 * back.
 */
export function combinedVerdict(before: MainLineState, verdict: SmokeVerdict): SmokeVerdict {
  if (before === "unknown" || before === verdict) return verdict;
  return verdict === "unmeasured" ? before : "flaky";
}
