// The model calls of a Codex session file (`$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-….jsonl`),
// read for `sessionUsage` (#1208, docs/architecture/usage.md). The shape was read from files Codex
// 0.118.0 to 0.155.0-alpha.9.2 wrote; Codex calls it no stable interface. Pure; only counts, the
// model names and times are read.

type Json = Readonly<Record<string, unknown>>;

/** One model call's counts; Codex reports no money. */
interface CodexCall {
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: null;
}

/** Codex's `TokenUsage`: `input` includes both cache counts, `output` the reasoning tokens. */
interface Counts {
  readonly input: number;
  readonly cached: number;
  readonly written: number;
  readonly output: number;
}

/** The file's own counts contradict each other, so no total of it can be trusted. */
export class CodexUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexUsageError";
  }
}

const NONE: Counts = { input: 0, cached: 0, written: 0, output: 0 };

function objectOf(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** The counts of a `total_token_usage` or `last_token_usage`; null when it is none. */
function countsOf(value: unknown): Counts | null {
  const usage = objectOf(value);
  const { input_tokens: input, cached_input_tokens: cached, output_tokens: output } = usage;
  // Older versions write no count of cache writes.
  const written = usage.cache_write_input_tokens ?? 0;
  if (!isCount(input) || !isCount(cached) || !isCount(output) || !isCount(written)) return null;
  if (cached + written > input) {
    throw new CodexUsageError("a Codex token count has more cached tokens than input tokens");
  }
  return { input, cached, written, output };
}

function minus(total: Counts, before: Counts): Counts {
  return {
    input: total.input - before.input,
    cached: total.cached - before.cached,
    written: total.written - before.written,
    output: total.output - before.output,
  };
}

const isNone = (counts: Counts): boolean => Object.values(counts).every((count) => count === 0);
const falls = (counts: Counts): boolean => Object.values(counts).some((count) => count < 0);

/** A `token_count` event's cumulative counts and those of its last call; null for another line. */
function tokenCount(line: Json) {
  const payload = objectOf(line.payload);
  if (line.type !== "event_msg" || payload.type !== "token_count") return null;
  const info = objectOf(payload.info);
  const total = countsOf(info.total_token_usage);
  return total === null ? null : { total, last: countsOf(info.last_token_usage) };
}

/** The milliseconds after its first line in which Codex has written a forked file's copied lines. */
const COPY_MS = 1000;

const timeOf = (line: Json): number =>
  typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN;

/**
 * Until when the lines of the file are copies, in ms; no time for a file that copied nothing. The
 * file of a subagent or a fork can start with its parent's history, token counts included, and no
 * field says where that ends (`subagent_history_start_ordinal` does not). But the copy is written
 * at once with the header, each line with the time of the write: in the 393 files looked at within
 * 50 ms, while no own call was counted in the first second. Some versions wrote a child's whole
 * file that way when it was done; there own counts cannot be told from copied ones, which is an
 * error rather than a count that is too low or too high.
 */
function copiedUntil(lines: readonly Json[]): number {
  const header = lines.find((line) => line.type === "session_meta");
  const { forked_from_id: origin, source } = objectOf(header?.payload);
  const child = typeof origin === "string" || objectOf(source).subagent !== undefined;
  if (header === undefined || !child) return Number.NaN;
  const until = timeOf(header) + COPY_MS;
  if (
    lines.some((line) => timeOf(line) >= until) ||
    lines.every((line) => tokenCount(line) === null)
  )
    return until;
  throw new CodexUsageError(
    "every line of this Codex subagent's file has one time, so its own token counts cannot be told from its parent's",
  );
}

/**
 * What a `token_count` adds: its cumulative total less the total before it, so a repeated event
 * adds nothing. The first own event has no own total before it, and a child's total may go on from
 * its parent's: there the last call's counts say what was added.
 */
function added(
  { total, last }: { readonly total: Counts; readonly last: Counts | null },
  before: Counts | null,
): Counts {
  if (before === null) return last ?? total;
  const step = minus(total, before);
  if (!falls(step)) return step;
  throw new CodexUsageError("the Codex session's cumulative token counts fall");
}

/**
 * The model calls of a Codex session file, one per rise of its cumulative count, each charged to
 * the model of the turn it is in (`turn_context`). Lines of another shape are skipped. Throws a
 * `CodexUsageError` when the counts contradict each other or no turn names a model.
 */
export function codexCalls(lines: readonly Json[]): CodexCall[] {
  const copied = copiedUntil(lines);
  const calls: CodexCall[] = [];
  let before: Counts | null = null;
  let model: unknown;
  for (const line of lines) {
    if (line.type === "turn_context") model = objectOf(line.payload).model ?? model;
    const count = tokenCount(line);
    if (count === null || timeOf(line) < copied) continue;
    // A context window that ran over: Codex sets its totals to zero and counts from there again.
    if (isNone(count.total)) before = NONE;
    const step = added(count, before);
    before = count.total;
    if (isNone(step)) continue;
    if (typeof model !== "string" || model === "") {
      throw new CodexUsageError("a Codex token count comes before any turn that names its model");
    }
    const { input, cached, written, output } = step;
    const fresh = input - cached - written;
    if (fresh < 0) {
      throw new CodexUsageError("the Codex session's cached tokens grow faster than its input");
    }
    calls.push({ model, input: fresh, output, cacheRead: cached, cacheWrite: written, cost: null });
  }
  return calls;
}
