import { z } from "zod";

/** A path glob: the Stage 0 matcher (`tools/lib/glob.mjs`) treats these characters literally. */
const globPattern = z
  .string()
  .min(1)
  .regex(
    /^[^{}[\]!]*$/,
    "unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
  );

/**
 * The tracker adapters (#127); an absent `tracker` means the first one. `local` is the product's
 * own task store (local mode, `docs/architecture/local-mode.md`); the ticket tools refuse it.
 */
const TRACKER_ADAPTERS = ["github-labels", "github-project", "local"] as const;

/**
 * `base`: a full ref name (`refs/…`) without whitespace, `..`, `~`, `^`, `:`, `?`, `*`, `[` or a
 * backslash, the characters git refuses in a ref name or reads as revision syntax.
 */
const fullRef = z
  .string()
  .regex(
    /^refs\/(?!.*\.\.)[^\s~^:?*[\\]+$/,
    "expected a full ref name (refs/…) without whitespace, .., ~, ^, :, ?, *, [ or \\",
  );

/** PRD "Override": an override expires after 14 days at the latest. */
const MAX_OVERRIDE_DAYS = 14;
const DAY_MS = 86_400_000;
const isoDate = z.iso.date();

/** The highest maturity level of the table in `level-table.ts`; the lowest is 0. */
const MAX_LEVEL = 4;

/**
 * `rule` of an override that puts a maturity level in force (`effectiveLevel`): `level:<n>`. Any
 * other rule is free text; one that starts with `level:` and names no level is refused, or a typo
 * would override nothing without a word.
 */
const LEVEL_RULE = /^level:([0-4])$/;

/** The level the override rule `rule` puts in force; null for a rule about something else. */
export function overrideLevel(rule: string): number | null {
  const level = LEVEL_RULE.exec(rule)?.[1];
  return level === undefined ? null : Number(level);
}

/** The maturity level the tech lead confirmed (K-1), who did and on which day. */
const confirmedLevel = z.object({
  confirmed: z.number().int().min(0).max(MAX_LEVEL),
  confirmedBy: z.string().min(1),
  confirmedAt: isoDate,
});

/**
 * One dated override of a rule (`overrides` in `.aletha/policy.json`): what it overrides, who
 * granted it, when, until when, why, and where the procedure that replaces the rule is written.
 */
const overrideEntry = z
  .object({
    rule: z
      .string()
      .min(1)
      .refine(
        (rule) => !rule.startsWith("level:") || overrideLevel(rule) !== null,
        `expected level:<n> with a level from 0 to ${String(MAX_LEVEL)}`,
      ),
    grantedBy: z.string().min(1),
    grantedAt: isoDate,
    until: isoDate,
    reason: z.string().min(1),
    see: z.string().min(1),
  })
  .superRefine((entry, ctx) => {
    // Zod may run this after a date failed; `Date.parse` rolls "2026-02-30" over to March 2.
    const dates = [entry.grantedAt, entry.until];
    if (!dates.every((date) => isoDate.safeParse(date).success)) return;
    const days = (Date.parse(entry.until) - Date.parse(entry.grantedAt)) / DAY_MS;
    if (days <= 0) {
      ctx.addIssue({ code: "custom", path: ["until"], message: "must be after grantedAt" });
    } else if (days > MAX_OVERRIDE_DAYS) {
      const message = `must be at most ${String(MAX_OVERRIDE_DAYS)} days after grantedAt`;
      ctx.addIssue({ code: "custom", path: ["until"], message });
    }
  });

/** The level that unlocks auto-merge (`level-table.ts`). */
export const AUTO_MERGE_LEVEL = 3;

/**
 * Whether the policy names a level that unlocks auto-merge: confirmed, or by a dated override.
 * Whether it is in force on a day is `effectiveLevel`'s answer, never the schema's.
 */
function namesMergeLevel(policy: {
  readonly level?: { readonly confirmed: number } | undefined;
  readonly overrides?: readonly { readonly rule: string }[] | undefined;
}): boolean {
  const overridden = (policy.overrides ?? []).map(({ rule }) => overrideLevel(rule) ?? 0);
  return Math.max(policy.level?.confirmed ?? 0, ...overridden) >= AUTO_MERGE_LEVEL;
}

/** `autoMerge.override`: who switched auto-merge on before the level that unlocks it, and why. */
const autoMergeOverride = z.object({
  grantedBy: z.string().min(1),
  grantedAt: z.iso.date(),
  reason: z.string().min(1),
});

// URL parsing alone would turn e.g. 127.1, 0x7f000001 and %6cocalhost into allowed hosts.
// Check the literal origin first, then the parsed host and port (URL rejects ports above 65535).
function isLoopbackBase(value: string): boolean {
  const raw = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/.exec(value);
  if (!raw) return false;
  const url = URL.parse(value);
  return url !== null && url.hostname === raw[1] && url.port !== "0";
}

// ECMAScript whitespace includes the BOM but omits Unicode's next-line character (U+0085).
const modelName = z.string().regex(/[^\s\u0085]/, "expected a non-blank model name");
const decisionModel = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("typesafe"),
    model: modelName.refine(
      (name) => !/^jev-(latest|preview)$/i.test(name.replace(/[\s\u0085]/g, "")),
      "pin a model version instead of a moving alias",
    ),
  }),
  z.strictObject({
    provider: z.literal("local"),
    model: modelName,
    baseUrl: z
      .string()
      .refine(isLoopbackBase, "expected an HTTP(S) origin on 127.0.0.1, localhost or [::1]"),
  }),
]);

/** Schema of `.aletha/policy.json`, schema version 1. */
const policySchema = z
  .object({
    schema: z.literal(1),
    // `owner` and `number` name the GitHub Project; required with `tracker.adapter`
    // "github-project" (checked below). `board` itself is required unless the tracker is
    // "local" (checked below).
    board: z
      .object({
        owner: z.string().min(1).optional(),
        number: z.number().int().positive().optional(),
        repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "expected <owner>/<repo>"),
      })
      .optional(),
    // The ref a task branch starts from and is measured against (local mode); absent means
    // `refs/remotes/origin/main`.
    base: fullRef.optional(),
    branchPrefix: z.string().min(1),
    wip: z.object({
      maxInProgress: z.number().int().positive(),
    }),
    protectedPaths: z.array(globPattern).min(1, "must list at least one pattern"),
    // The code-owner model (`humanMergeFiles`, `renderCodeowners`), both keys or neither: the
    // GitHub login that owns every path outside `agentPaths` and every protected path, and the
    // allowlist of paths an agent may change without a human merge.
    codeOwner: z
      .string()
      .regex(
        /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/,
        "expected a GitHub login (1 to 39 letters, digits or inner single hyphens)",
      )
      .optional(),
    agentPaths: z.array(globPattern).min(1, "must list at least one pattern").optional(),
    // Who the ticket tools act as on GitHub (#125): the ambient login ("shared", also when the key
    // is absent) or the agent GitHub App ("app").
    identity: z.object({ agent: z.enum(["shared", "app"]) }).optional(),
    // Where the ticket tools keep a ticket's status, priority and size (#127).
    tracker: z.object({ adapter: z.enum(TRACKER_ADAPTERS) }).optional(),
    autoMerge: z.object({
      enabled: z.boolean(),
      mode: z.enum(["native", "poll"]),
      method: z.enum(["merge", "squash", "rebase"]),
      // Required while `enabled` is true and the policy names no level that unlocks auto-merge
      // (checked below); one that is present is always validated.
      override: autoMergeOverride.optional(),
    }),
    // Dated overrides of a rule, each with an end date (#356); `autoMerge.override` predates them.
    overrides: z.array(overrideEntry).optional(),
    // The confirmed maturity level (#1209); absent means no level is confirmed.
    level: confirmedLevel.optional(),
    // Where `aletha hook stop` records the token usage of ticket sessions (#256, #635): in the
    // ticket's evidence bundle, committed with it ("commit", also when the key is absent), or only
    // on this machine under `.aletha/.cache/usage/` ("local", the owner's opt-out).
    usage: z.enum(["commit", "local"]).optional(),
    // Advisory only. No configured provider unless the repository opts in.
    decisionModel: decisionModel.optional(),
  })
  .superRefine((policy, ctx) => {
    if (policy.codeOwner !== undefined && policy.agentPaths === undefined) {
      ctx.addIssue({ code: "custom", path: ["agentPaths"], message: "required with codeOwner" });
    }
    if (policy.agentPaths !== undefined && policy.codeOwner === undefined) {
      ctx.addIssue({ code: "custom", path: ["codeOwner"], message: "required with agentPaths" });
    }
  })
  .superRefine((policy, ctx) => {
    if (policy.board === undefined) {
      if (policy.tracker?.adapter !== "local") {
        const message = 'required unless tracker.adapter is "local"';
        ctx.addIssue({ code: "custom", path: ["board"], message });
      }
    } else if (policy.tracker?.adapter === "github-project") {
      for (const key of ["owner", "number"] as const) {
        if (policy.board[key] !== undefined) continue;
        const message = 'required with tracker.adapter "github-project"';
        ctx.addIssue({ code: "custom", path: ["board", key], message });
      }
    }
  })
  .superRefine((policy, ctx) => {
    if (!policy.autoMerge.enabled || policy.autoMerge.override !== undefined) return;
    if (namesMergeLevel(policy)) return;
    // The message a missing required key gets, as before the key became optional.
    for (const issue of autoMergeOverride.safeParse(undefined).error?.issues ?? []) {
      ctx.addIssue({ code: "custom", path: ["autoMerge", "override"], message: issue.message });
    }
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

/** `text` of a policy with its control characters escaped, so it stays on the line it is printed on. */
export function printable(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
  );
}

/** Validates parsed JSON against the policy schema; throws a `PolicyError` naming each key path. */
export function parsePolicy(input: unknown): Policy {
  const result = policySchema.safeParse(input);
  if (result.success) return result.data;
  throw new PolicyError(
    result.error.issues.flatMap((issue) => {
      const path = issue.path.map(String);
      // Unlike schema paths, unknown keys come from the policy.
      if (issue.code === "unrecognized_keys") {
        return issue.keys.map((key) => `${[...path, printable(key)].join(".")}: unknown key`);
      }
      return `${path.length === 0 ? "(root)" : path.join(".")}: ${issue.message}`;
    }),
  );
}
