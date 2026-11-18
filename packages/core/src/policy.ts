import { z } from "zod";

/** Schema of `.trellis/policy.json`, schema version 1. */
const policySchema = z.object({
  schema: z.literal(1),
  board: z.object({
    owner: z.string().min(1),
    number: z.number().int().positive(),
    repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "expected <owner>/<repo>"),
  }),
  branchPrefix: z.string().min(1),
  wip: z.object({
    maxInProgress: z.number().int().positive(),
  }),
  // The Stage 0 matcher (`tools/lib/glob.mjs`) treats these characters literally.
  protectedPaths: z
    .array(
      z
        .string()
        .min(1)
        .regex(
          /^[^{}[\]!]*$/,
          "unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
        ),
    )
    .min(1, "must list at least one pattern"),
  autoMerge: z.object({
    enabled: z.boolean(),
    mode: z.enum(["native", "poll"]),
    method: z.enum(["merge", "squash", "rebase"]),
    override: z.object({
      grantedBy: z.string().min(1),
      grantedAt: z.iso.date(),
      reason: z.string().min(1),
    }),
  }),
});

export type Policy = z.infer<typeof policySchema>;

/** Invalid policy; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class PolicyError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "PolicyError";
    this.issues = issues;
  }
}

/** Validates parsed JSON against the policy schema; throws a `PolicyError` naming each key path. */
export function parsePolicy(input: unknown): Policy {
  const result = policySchema.safeParse(input);
  if (result.success) return result.data;
  throw new PolicyError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}
