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
  /** Models in the order of their first use across the files, sessions and lines. */
  readonly byModel: readonly ModelTokens[];
  /** USD; null unless every model of every session's line has a cost. */
  readonly cost: number | null;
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
  let cost: number | null = 0;
  for (const { models } of lines) {
    for (const usage of models) {
      const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      byModel.set(usage.model, (byModel.get(usage.model) ?? 0) + tokens);
      cost = cost === null || usage.cost === null ? null : cost + usage.cost;
    }
  }
  const models = [...byModel].map(([model, tokens]) => ({ model, tokens }));
  return { total: models.reduce((sum, { tokens }) => sum + tokens, 0), byModel: models, cost };
}

/** The `tokens_by_model` cell: `<model>=<tokens>` joined by `;`, empty without tokens. */
export function tokensByModelCell(tokens: ChangeTokens | null): string {
  return tokens === null
    ? ""
    : tokens.byModel.map(({ model, tokens: n }) => `${model}=${String(n)}`).join(";");
}

/** USD with 4 decimals, as the `cost_usd` and `cost_per_change_usd` cells print it. */
export const COST_DECIMALS = 4;

/** The `tokens`, `tokens_by_model` and `cost_usd` cells of `metrics changes`; empty without. */
export function tokenCells(tokens: ChangeTokens | null) {
  return {
    tokens: tokens === null ? "" : String(tokens.total),
    tokens_by_model: tokensByModelCell(tokens),
    cost_usd: tokens?.cost?.toFixed(COST_DECIMALS) ?? "",
  };
}

/**
 * The tokens line of `metrics changes --format text` over the `tokens` of its changes (`kind`
 * `change`): how many have a usage file, their token sum, and the cost when each of them has one.
 */
export function tokensLine(tokens: readonly (ChangeTokens | null)[]): string {
  const measured = tokens.filter((entry): entry is ChangeTokens => entry !== null);
  const head = `tokens: ${String(measured.length)} of ${String(tokens.length)} changes`;
  if (measured.length === 0) return `${head} (none has a usage file in its bundle)`;
  const sum = measured.reduce((total, { total: n }) => total + n, 0);
  const costs = measured.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const cost =
    costs.length === measured.length
      ? `, ${costs.reduce((total, value) => total + value, 0).toFixed(COST_DECIMALS)} USD`
      : ", cost not measured (a session without one)";
  return `${head}, ${String(sum)} tokens${cost}`;
}

/** The token columns of a summary window (`metrics summary`, #636). */
export interface WindowTokens {
  /** The window's changes with tokens. */
  readonly token_changes: number;
  /** Their token sum over their number, rounded; null below `--min-sample` of them. */
  readonly tokens_per_change: number | null;
  /** Their cost over their number; null below `--min-sample` or when one of them has none. */
  readonly cost_per_change_usd: number | null;
}

/** The token columns over the `tokens` of a window's changes (`kind` `change`). */
export function windowTokens(
  tokens: readonly (ChangeTokens | null)[],
  minSample: number,
): WindowTokens {
  const measured = tokens.filter((entry): entry is ChangeTokens => entry !== null);
  const n = measured.length;
  const enough = n >= Math.max(1, minSample);
  const sum = measured.reduce((total, { total: t }) => total + t, 0);
  const costs = measured.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const cost = costs.reduce((total, value) => total + value, 0);
  return {
    token_changes: n,
    tokens_per_change: enough ? Math.round(sum / n) : null,
    cost_per_change_usd: enough && costs.length === n ? cost / n : null,
  };
}
