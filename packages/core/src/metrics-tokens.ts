import { UsageFileError, parseUsageFile } from "./session-usage.ts";
import type { UsageLine } from "./session-usage.ts";

// K-2 cost per PR, the token part (#256, #636): a change's tokens from the usage files
// (`usage.jsonl`, docs/architecture/usage.md) of the passing bundles it added or modified. Pure:
// the CLI reads the files at the change's commit and hands their text in.

/** The tokens of one model in a change. */
export interface ModelTokens {
  readonly model: string;
  /** `input + output + cacheRead + cacheWrite` over every session of every usage file. */
  readonly tokens: number;
}

/** A change's tokens: the total, per model, and the cost when every session reported one. */
export interface ChangeTokens {
  readonly total: number;
  /**
   * Models in the order the sessions first appear (file by file), each session's models in the
   * order of its last line.
   */
  readonly byModel: readonly ModelTokens[];
  /** USD rounded half up to `COST_DECIMALS`; null unless every model of every session has one. */
  readonly cost: number | null;
}

/** USD with 4 decimals, as the `cost_usd` and `cost_per_change_usd` cells print it. */
export const COST_DECIMALS = 4;
const COST_SCALE = 10 ** COST_DECIMALS;
/** A reported cost is read in whole 1e-10 USD, which drops the float noise of its decimal text. */
const REPORTED_SCALE = 10 ** 10;

/** `a / b` rounded half up, for whole `a ≥ 0` and `b > 0`, in whole numbers. */
function halfUp(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/** The sessions of a usage file's `text` (each its last line); none for a file that is invalid. */
function sessions(text: string): UsageLine[] {
  try {
    return parseUsageFile(text);
  } catch (error) {
    if (error instanceof UsageFileError) return [];
    throw error;
  }
}

/**
 * The tokens of a change from the texts of its bundles' usage files: per session its last line
 * (`parseUsageFile`), summed over every session of every file. Null when no file holds a session:
 * not measured, never zero. A file that `parseUsageFile` refuses counts as none.
 */
export function changeTokens(texts: readonly string[]): ChangeTokens | null {
  const lines = texts.flatMap(sessions);
  if (lines.length === 0) return null;
  const byModel = new Map<string, number>();
  let costUnits: number | null = 0;
  for (const { models } of lines) {
    for (const usage of models) {
      const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      byModel.set(usage.model, (byModel.get(usage.model) ?? 0) + tokens);
      costUnits =
        costUnits === null || usage.cost === null
          ? null
          : costUnits + Math.round(usage.cost * REPORTED_SCALE);
    }
  }
  const models = [...byModel].map(([model, tokens]) => ({ model, tokens }));
  const cost =
    costUnits === null ? null : halfUp(costUnits, REPORTED_SCALE / COST_SCALE) / COST_SCALE;
  return { total: models.reduce((sum, { tokens }) => sum + tokens, 0), byModel: models, cost };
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
    tokens: tokens === null ? "" : String(tokens.total),
    tokens_by_model: tokensByModelCell(tokens),
    cost_usd: tokens?.cost?.toFixed(COST_DECIMALS) ?? "",
  };
}

/** The measured among `tokens`, their token sum, and their cost in 1e-4 USD (null if one lacks it). */
function measuredTokens(tokens: readonly (ChangeTokens | null)[]) {
  const measured = tokens.filter((entry): entry is ChangeTokens => entry !== null);
  const sum = measured.reduce((total, { total: n }) => total + n, 0);
  const costs = measured.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const units = costs.reduce((total, value) => total + Math.round(value * COST_SCALE), 0);
  return { n: measured.length, sum, costUnits: costs.length === measured.length ? units : null };
}

/**
 * The tokens line of `metrics changes --format text` over the `tokens` of its changes (`kind`
 * `change`): how many have tokens, their token sum, and the cost when each of them has one.
 */
export function tokensLine(tokens: readonly (ChangeTokens | null)[]): string {
  const { n, sum, costUnits } = measuredTokens(tokens);
  const head = `tokens: ${String(n)} of ${String(tokens.length)} changes`;
  if (n === 0) return `${head} (none has a valid usage file in a passing bundle)`;
  const cost =
    costUnits === null
      ? ", cost not measured (a session without one)"
      : `, ${(costUnits / COST_SCALE).toFixed(COST_DECIMALS)} USD`;
  return `${head}, ${String(sum)} tokens${cost}`;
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
): WindowTokens {
  const { n, sum, costUnits } = measuredTokens(tokens);
  const enough = n >= Math.max(1, minSample);
  return {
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
  tokens: Readonly<Record<keyof WindowTokens, number | null>>,
  changes: number,
  minSample: number,
): string {
  const n = tokens.token_changes ?? 0;
  if (n === 0) {
    return "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)";
  }
  const fraction = `${String(n)} of ${String(changes)} changes`;
  if (tokens.tokens_per_change === null) {
    return `  tokens per change - (${fraction}: below the minimum sample of ${String(minSample)} changes)`;
  }
  const cost =
    tokens.cost_per_change_usd === null
      ? ", cost not measured (a change without one)"
      : `, cost per change ${tokens.cost_per_change_usd.toFixed(COST_DECIMALS)} USD`;
  return `  tokens per change ${String(tokens.tokens_per_change)}${cost} (${fraction})`;
}
