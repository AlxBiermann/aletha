import type { AdvisoryUsage } from "./advisory-usage.ts";
import { halfUp } from "./half-up.ts";
import { UsageFileError, parseUsageRecords } from "./session-usage.ts";
import type { UsageLine } from "./session-usage.ts";

// K-2 cost per PR, the token part (#256, #636): a change's tokens from the usage files
// (`usage.jsonl`, docs/architecture/usage.md) of the passing bundles it added or modified. Pure:
// the CLI reads the files at the change's commit and hands their text in.

/** The tokens of one model in a change. */
export interface ModelTokens {
  readonly model: string;
  /** Session tokens including cache, plus reported advisory input and output. */
  readonly tokens: number;
}

/** A change's known tokens, and the cost only when all of its usage is priced. */
export interface ChangeTokens {
  /** Null for unknown calls or replays alone; zero is a measurement. */
  readonly total: number | null;
  /** Session models in their existing order, then new advisory models in first-call order. */
  readonly byModel: readonly ModelTokens[];
  /** USD rounded half up to `COST_DECIMALS`. Advisory calls never supply a price. */
  readonly cost: number | null;
  /** A replay alone adds neither an observation nor an unpriced dispatch. */
  readonly advisory?: "measured" | "incomplete" | "replay";
}

/** USD with 4 decimals, as the `cost_usd` and `cost_per_change_usd` cells print it. */
export const COST_DECIMALS = 4;
const COST_SCALE = 10 ** COST_DECIMALS;
/** A reported cost is read in whole 1e-10 USD, which drops the float noise of its decimal text. */
const REPORTED_SCALE = 10 ** 10;

interface UsageFile {
  readonly issue: number;
  readonly text: string;
}

function records({ issue, text }: UsageFile) {
  try {
    return parseUsageRecords(text, issue);
  } catch (error) {
    if (error instanceof UsageFileError) return null;
    throw error;
  }
}

/** The parser returns immutable calls in schema key order, independent of wire key order. */
function conflicts(call: AdvisoryUsage, seen: ReadonlyMap<string, AdvisoryUsage>): boolean {
  const first = seen.get(call.callId);
  return first !== undefined && JSON.stringify(first) !== JSON.stringify(call);
}

/** Validate the whole import before claiming any ID. Reverts retain only the session projection. */
function usageForChange(files: readonly UsageFile[], seen: Map<string, AdvisoryUsage> | null) {
  const calls: AdvisoryUsage[] = [];
  let replay = false;
  const sessions = files.flatMap((file) => {
    const usage = records(file);
    if (!usage) return [];
    if (!seen) return usage.sessions;
    if (usage.calls.some((call) => conflicts(call, seen))) return [];
    for (const call of usage.calls) {
      if (seen.has(call.callId)) {
        replay = true;
        continue;
      }
      seen.set(call.callId, call);
      calls.push(call);
    }
    return usage.sessions;
  });
  return { sessions, calls, replay };
}

function sessionTotals(sessions: readonly UsageLine[], priced: boolean) {
  const byModel = new Map<string, number>();
  let costUnits: number | null = priced ? 0 : null;
  for (const { models } of sessions) {
    for (const usage of models) {
      const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      byModel.set(usage.model, (byModel.get(usage.model) ?? 0) + tokens);
      costUnits =
        costUnits === null || usage.cost === null
          ? null
          : costUnits + Math.round(usage.cost * REPORTED_SCALE);
    }
  }
  const cost =
    costUnits === null ? null : halfUp(costUnits, REPORTED_SCALE / COST_SCALE) / COST_SCALE;
  return { byModel, cost };
}

/** Report-local identity for calls; sessions still count anew in each passing changed bundle. */
export function changeTokens(
  files: readonly UsageFile[],
  seen: Map<string, AdvisoryUsage> | null = new Map(),
): ChangeTokens | null {
  const { sessions, calls, replay } = usageForChange(files, seen);
  if (sessions.length + calls.length === 0) {
    return replay ? { total: null, byModel: [], cost: null, advisory: "replay" } : null;
  }
  const { byModel, cost } = sessionTotals(sessions, calls.length === 0);
  let advisory: "measured" | "incomplete" = "measured";
  for (const call of calls) {
    if (call.measurement === "unknown") advisory = "incomplete";
    else byModel.set(call.model, (byModel.get(call.model) ?? 0) + call.input + call.output);
  }
  const models = [...byModel].map(([model, tokens]) => ({ model, tokens }));
  const total =
    sessions.length + models.length > 0
      ? models.reduce((sum, { tokens }) => sum + tokens, 0)
      : null;
  return { total, byModel: models, cost, ...(calls.length > 0 && { advisory }) };
}

/** The `tokens_by_model` cell: `<model>=<tokens>` joined by `;`, empty without tokens. */
export function tokensByModelCell(tokens: ChangeTokens | null): string {
  return tokens === null
    ? ""
    : tokens.byModel.map(({ model, tokens: n }) => `${model}=${String(n)}`).join(";");
}

/** The `tokens`, `tokens_by_model` and `cost_usd` cells of `metrics changes`; empty without. */
export function tokenCells(tokens: ChangeTokens | null) {
  return {
    tokens: tokens?.total == null ? "" : String(tokens.total),
    tokens_by_model: tokensByModelCell(tokens),
    cost_usd: tokens?.cost?.toFixed(COST_DECIMALS) ?? "",
  };
}

export const USAGE_GAPS = {
  incomplete: "unknown advisory usage",
  replay: "advisory calls already counted",
};
type UsageGap = keyof typeof USAGE_GAPS;

/** The measured among `tokens`, their token sum, and their cost in 1e-4 USD (null if one lacks it). */
function measuredTokens(tokens: readonly (ChangeTokens | null)[]) {
  let n = 0;
  let sum = 0;
  let costUnits: number | null = 0;
  let advisory = false;
  let gap: UsageGap | undefined;
  for (const entry of tokens) {
    if (!entry) continue;
    if (entry.advisory === "replay") {
      gap ??= "replay";
      continue;
    }
    if (entry.advisory) advisory = true;
    if (entry.advisory === "incomplete") gap = "incomplete";
    if (entry.cost === null) costUnits = null;
    else if (costUnits !== null) costUnits += Math.round(entry.cost * COST_SCALE);
    if (entry.total === null) continue;
    n++;
    sum += entry.total;
  }
  return { n, sum, costUnits, advisory, gap };
}

/**
 * The tokens line of `metrics changes --format text` over the `tokens` of its changes (`kind`
 * `change`): how many have tokens, their token sum, and the cost when each of them has one.
 */
export function tokensLine(tokens: readonly (ChangeTokens | null)[]): string {
  const { n, sum, costUnits, advisory, gap } = measuredTokens(tokens);
  const head = `tokens: ${String(n)} of ${String(tokens.length)} changes`;
  if (n === 0 && gap) return `${head} (not measured: ${USAGE_GAPS[gap]})`;
  if (n === 0) return `${head} (none has a valid usage file in a passing bundle)`;
  const why = advisory ? "advisory calls have no price" : "a session without one";
  const cost =
    costUnits === null
      ? `cost not measured (${why})`
      : `${(costUnits / COST_SCALE).toFixed(COST_DECIMALS)} USD`;
  return `${head}, ${String(sum)} tokens${gap === "incomplete" ? INCOMPLETE_TEXT : ""}, ${cost}`;
}

export const INCOMPLETE_TEXT = ` (incomplete: ${USAGE_GAPS.incomplete})`;

// Presentation metadata travels with the row, never as a CSV or JSON column.
const GAP = Symbol("usage gap");
export interface TokenCoverage {
  readonly [GAP]?: UsageGap;
}

/** The token columns of a summary window (`metrics summary`, #636). */
export interface WindowTokens {
  /** The window's changes with tokens. */
  readonly token_changes: number;
  /** Their token sum over their number, rounded half up; null below `--min-sample` of them. */
  readonly tokens_per_change: number | null;
  /** Their cost over their number, half up to `COST_DECIMALS`; null below it or if one lacks one. */
  readonly cost_per_change_usd: number | null;
}

/** The token columns over the `tokens` of a window's changes (`kind` `change`). */
export function windowTokens(
  tokens: readonly (ChangeTokens | null)[],
  minSample: number,
): WindowTokens & TokenCoverage {
  const { n, sum, costUnits, gap } = measuredTokens(tokens);
  const enough = n >= Math.max(1, minSample);
  return {
    ...(gap && { [GAP]: gap }),
    token_changes: n,
    tokens_per_change: enough ? halfUp(sum, n) : null,
    cost_per_change_usd: enough && costUnits !== null ? halfUp(costUnits, n) / COST_SCALE : null,
  };
}

/**
 * The tokens line of a `metrics summary` text block for `tokens` of a window with `changes`: tokens
 * and cost per change over the changes with tokens, `-` and why, or that no change in the window
 * has any.
 */
export function windowTokensLine(
  tokens: Readonly<Record<keyof WindowTokens, number | null>> & TokenCoverage,
  changes: number,
  minSample: number,
): string {
  const n = tokens.token_changes ?? 0;
  const gap = tokens[GAP];
  const note = gap === "incomplete" ? INCOMPLETE_TEXT : "";
  if (n === 0 && gap) return `  not measured: tokens (${USAGE_GAPS[gap]})`;
  if (n === 0) {
    return "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)";
  }
  const fraction = `${String(n)} of ${String(changes)} changes`;
  if (tokens.tokens_per_change === null) {
    return `  tokens per change - (${fraction}: below the minimum sample of ${String(minSample)} changes)${note}`;
  }
  const cost =
    tokens.cost_per_change_usd === null
      ? ", cost not measured (a change without one)"
      : `, cost per change ${tokens.cost_per_change_usd.toFixed(COST_DECIMALS)} USD`;
  return `  tokens per change ${String(tokens.tokens_per_change)}${note}${cost} (${fraction})`;
}
