import { z } from "zod";
import type { GateCheck } from "./gate-config.ts";
import { GATE_GROUPS, gateGroupName, gateGroupSchema, groupConclusion } from "./gate-group.ts";
import type { GateGroup, MemberStatus } from "./gate-group.ts";

const id = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "expected a kebab-case id (a-z, 0-9, -)");
const seconds = z.number().nonnegative("must not be negative");
const group = gateGroupSchema;

/** One selected check of the run; the keys after `seconds` depend on `status`. */
const checkSchema = z.discriminatedUnion(
  "status",
  [
    z.strictObject({ id, status: z.literal("pass"), seconds, group: group.optional() }),
    z.strictObject({
      id,
      status: z.literal("skip"),
      seconds,
      group: group.optional(),
      reason: z.string(),
    }),
    z.strictObject({
      id,
      status: z.literal("fail"),
      seconds,
      group: group.optional(),
      // What the report prints under `✖ <id>`: output excerpt, the runner's reason, the fix line.
      lines: z.array(z.string()),
    }),
  ],
  { error: "must be one of pass, skip, fail" },
);

type ResultCheck = z.infer<typeof checkSchema>;

const groupSchema = z.strictObject({
  group,
  name: z.string(),
  conclusion: z.enum(["success", "failure", "neutral"], {
    error: "must be one of success, failure, neutral",
  }),
  // The ids of every check the config puts in the group, in file order.
  checks: z.array(id),
  // Those of them the run did not select.
  missing: z.array(id),
});

type ResultGroup = z.infer<typeof groupSchema>;

/** A path into the results file and what is wrong there. */
type Issue = [path: (string | number)[], message: string];

/** The status the run gave check `member` of `entry`'s group; `undefined` when it has none. */
function memberStatus(
  member: string,
  entry: ResultGroup,
  checks: readonly ResultCheck[],
): MemberStatus {
  if (entry.missing.includes(member)) return undefined;
  return checks.find((check) => check.id === member && check.group === entry.group)?.status;
}

/**
 * The problems of a group entry's two lists, which the writer never produces: an id listed twice,
 * a `missing` id that is no check of the group, and a check that neither has a result nor is
 * under `missing`.
 */
function listIssues(entry: ResultGroup, index: number, checks: readonly ResultCheck[]): Issue[] {
  const issues: Issue[] = [];
  for (const key of ["checks", "missing"] as const) {
    const ids = entry[key];
    const twice = ids.find((member, at) => ids.indexOf(member) !== at);
    if (twice !== undefined) issues.push([["groups", index, key], `${twice} is listed twice`]);
  }
  for (const member of entry.missing) {
    if (entry.checks.includes(member)) continue;
    issues.push([["groups", index, "missing"], `${member} is not among the group's checks`]);
  }
  for (const member of entry.checks) {
    if (entry.missing.includes(member)) continue;
    if (memberStatus(member, entry, checks) !== undefined) continue;
    const message = `${member} has no result in checks and is not under missing`;
    issues.push([["groups", index, "checks"], message]);
  }
  return issues;
}

/** The problems of the group entry at `index`: its place, name, lists and conclusion. */
function groupIssues(entry: ResultGroup, index: number, checks: readonly ResultCheck[]): Issue[] {
  const issues: Issue[] = [];
  const expected = GATE_GROUPS[index];
  if (entry.group !== expected) {
    issues.push([["groups", index, "group"], `must be ${String(expected)}`]);
  }
  if (entry.name !== gateGroupName(entry.group)) {
    issues.push([["groups", index, "name"], `must be ${gateGroupName(entry.group)}`]);
  }
  issues.push(...listIssues(entry, index, checks));
  // The conclusion the entry's own lists and the run's checks imply.
  const implied = groupConclusion(
    entry.checks.map((member) => memberStatus(member, entry, checks)),
  );
  if (entry.conclusion !== implied) {
    issues.push([["groups", index, "conclusion"], `must be ${implied}, as its checks imply`]);
  }
  return issues;
}

/** The problems of `checks` against `groups`: a repeated id, a grouped check its group does not list. */
function checkIssues(checks: readonly ResultCheck[], groups: readonly ResultGroup[]): Issue[] {
  const issues: Issue[] = [];
  checks.forEach((check, index) => {
    const earlier = checks.findIndex((other) => other.id === check.id);
    if (earlier !== index) {
      issues.push([["checks", index, "id"], `duplicate id, also checks.${String(earlier)}.id`]);
    }
    if (check.group === undefined) return;
    const entry = groups.find((candidate) => candidate.group === check.group);
    if (entry?.checks.includes(check.id) === true && !entry.missing.includes(check.id)) return;
    issues.push([
      ["checks", index, "group"],
      `${check.id} has a result, so ${check.group} must list it under checks and not under missing`,
    ]);
  });
  return issues;
}

/**
 * Schema of the file `aletha gate run --results <file>` writes, schema version 1. Beyond the
 * shape it holds what the writer guarantees, so a reader never trusts a stored verdict: `green`
 * is what the checks say, the groups are the three of `GATE_GROUPS` in order, and each group's
 * conclusion is the one its checks imply (`groupConclusion`).
 */
const gateResultSchema = z
  .strictObject({
    schema: z.literal(1),
    // `git rev-parse HEAD` of the judged tree; null when it is no git repository or has no commit.
    head: z
      .string()
      .regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, "expected a full commit id")
      .nullable(),
    // The config the run was judged with: `--config` as given, and the sha256 of the bytes parsed.
    config: z.strictObject({
      path: z.string().min(1, "must not be empty"),
      sha256: z.string().regex(/^[0-9a-f]{64}$/, "expected a sha256 in lower-case hex"),
    }),
    green: z.boolean(),
    // One entry per check the run selected, in file order.
    checks: z.array(checkSchema),
    groups: z
      .array(groupSchema)
      .length(GATE_GROUPS.length, `must list exactly ${GATE_GROUPS.join(", ")}, in this order`),
  })
  .superRefine((result, ctx) => {
    const green = result.checks.every((check) => check.status !== "fail");
    const issues: Issue[] = [
      ...(result.green === green
        ? []
        : [[["green"], `must be ${String(green)}, as its checks say`] satisfies Issue]),
      ...checkIssues(result.checks, result.groups),
      ...result.groups.flatMap((entry, index) => groupIssues(entry, index, result.checks)),
    ];
    for (const [path, message] of issues) ctx.addIssue({ code: "custom", path, message });
  });

export type GateResult = z.infer<typeof gateResultSchema>;

/** Invalid results file; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class GateResultError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GateResultError";
    this.issues = issues;
  }
}

/**
 * Validates a parsed results file; throws a `GateResultError` naming each key path. Refuses an
 * unknown key, a missing group, and a stored `green` or group conclusion that the file's own
 * checks do not imply.
 */
export function parseGateResult(input: unknown): GateResult {
  const result = gateResultSchema.safeParse(input);
  if (result.success) return result.data;
  throw new GateResultError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}

/** A selected check as the run ended it; `lines` are a red check's report lines. */
export type CheckOutcome =
  | { readonly id: string; readonly status: "pass"; readonly seconds: number }
  | {
      readonly id: string;
      readonly status: "skip";
      readonly seconds: number;
      readonly reason: string;
    }
  | {
      readonly id: string;
      readonly status: "fail";
      readonly seconds: number;
      readonly lines: readonly string[];
    };

/** What a run knows when it ends. */
export interface GateResultInput {
  /** The judged commit, or null. */
  readonly head: string | null;
  readonly config: { readonly path: string; readonly sha256: string };
  /** Every check of the config, in file order; the groups are read from these. */
  readonly checks: readonly GateCheck[];
  /** The selected checks' outcomes, in file order. */
  readonly outcomes: readonly CheckOutcome[];
}

/** An outcome as the file's entry, keys in the file's order, with the check's group if it has one. */
function entryOf(outcome: CheckOutcome, groupOf: ReadonlyMap<string, GateGroup>): ResultCheck {
  const { id: checkId, seconds: took } = outcome;
  const found = groupOf.get(checkId);
  const grouped = found === undefined ? {} : { group: found };
  if (outcome.status === "pass") return { id: checkId, status: "pass", seconds: took, ...grouped };
  if (outcome.status === "skip") {
    return { id: checkId, status: "skip", seconds: took, ...grouped, reason: outcome.reason };
  }
  return { id: checkId, status: "fail", seconds: took, ...grouped, lines: [...outcome.lines] };
}

/**
 * The content of the results file: the judged commit, the config, the gate's verdict, each
 * selected check, and the three groups with their conclusions (`groupConclusion`). A group lists
 * every check the config puts in it, also those the run did not select (`missing`).
 */
export function buildGateResult(input: GateResultInput): GateResult {
  const { head, config, checks, outcomes } = input;
  const groupOf = new Map(
    checks.flatMap((check) => (check.group === undefined ? [] : [[check.id, check.group]])),
  );
  const status = new Map(outcomes.map((outcome) => [outcome.id, outcome.status]));
  return {
    schema: 1,
    head,
    config: { path: config.path, sha256: config.sha256 },
    green: outcomes.every((outcome) => outcome.status !== "fail"),
    checks: outcomes.map((outcome) => entryOf(outcome, groupOf)),
    groups: GATE_GROUPS.map((name) => {
      const members = checks.filter((check) => check.group === name).map((check) => check.id);
      return {
        group: name,
        name: gateGroupName(name),
        conclusion: groupConclusion(members.map((member) => status.get(member))),
        checks: members,
        missing: members.filter((member) => !status.has(member)),
      };
    }),
  };
}
