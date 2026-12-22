import { z } from "zod";
import {
  commitSchema,
  oneLineSchema,
  runSchema,
  subjectSchema,
  tokenCountSchema,
} from "./audit-log.ts";
import { AGENT_AUTOMATIONS } from "./automations.ts";
import { issueLines } from "./github-snapshot.ts";

// The result file of `aletha factory run` (docs/architecture/factory.md, "The agent runner"). It is
// written by the job that ran the agent, so a reader treats it as untrusted input. Pure.

/** Every way an agent run fails, each found by the runner and never taken from the agent's words. */
export const AGENT_FAILURES = [
  "not-started",
  "budget-spent",
  "unmeasured",
  "timeout",
  "exit-code",
  "checkout-changed",
  "no-commit",
  "rewritten",
  "protected-path",
  "gate-red",
] as const;
export type AgentFailure = (typeof AGENT_FAILURES)[number];

const resultSchema = z
  .strictObject({
    schema: z.literal(1),
    automation: z.enum(AGENT_AUTOMATIONS),
    subject: subjectSchema,
    run: runSchema,
    /** The commit of the default branch the run started from. */
    base: commitSchema,
    branch: z.string().regex(/^[^\s~^:?*[\\-][^\s~^:?*[\\]*$/, "expected a branch name"),
    /** The commits on the branch, oldest first. */
    commits: z.array(commitSchema),
    gate: z.enum(["green", "red", "not-run"]),
    /** Null: not measured. */
    tokens: tokenCountSchema.nullable(),
    minutes: z.number().nonnegative(),
    failure: z.enum(AGENT_FAILURES).nullable(),
    reason: oneLineSchema,
  })
  .superRefine((result, ctx) => {
    if (result.failure !== null) return;
    if (result.gate === "green" && result.commits.length > 0 && result.tokens !== null) return;
    const message = "null needs a green gate, a commit and measured tokens";
    ctx.addIssue({ code: "custom", path: ["failure"], message });
  });

export type AgentResult = z.infer<typeof resultSchema>;

/** Invalid result file; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class AgentResultError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "AgentResultError";
    this.issues = issues;
  }
}

/** Validates parsed JSON; throws an `AgentResultError` naming each key. */
export function parseAgentResult(input: unknown): AgentResult {
  const result = resultSchema.safeParse(input);
  if (result.success) return result.data;
  throw new AgentResultError(issueLines(result.error.issues));
}
