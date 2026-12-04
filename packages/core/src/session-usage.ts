import { z } from "zod";
import { issueLines } from "./github-snapshot.ts";

// Token usage of an agent session (#256, #634): read from the harness's own session file as plain
// counts per model, and kept as one line per session in a usage file
// (`.aletha/evidence/<N>/usage.jsonl`). Pure: the caller reads and writes the files. Only the
// usage fields and the model name are read; no content of a session leaves this module.

/** The harnesses whose session files `sessionUsage` reads. */
export const USAGE_HARNESSES = ["claude", "omp"] as const;
export type UsageHarness = (typeof USAGE_HARNESSES)[number];

const count = z.int().nonnegative();

const modelUsageSchema = z.strictObject({
  model: z.string().min(1),
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  /** USD as the harness reported it; null when it reported none (Claude Code never does). */
  cost: z.number().nonnegative().nullable(),
});

const usageLineSchema = z.strictObject({
  schema: z.literal(1),
  session: z.string().min(1),
  harness: z.enum(USAGE_HARNESSES),
  /** When the totals were read: an ISO 8601 date-time in UTC. */
  at: z.iso.datetime(),
  models: z.array(modelUsageSchema),
});

/** The totals of one model in one session. */
export type ModelUsage = z.infer<typeof modelUsageSchema>;
/** One line of a usage file: a session's totals per model at its latest stop. */
export type UsageLine = z.infer<typeof usageLineSchema>;

/** Invalid usage file; `issues` holds one `line <n>: <key>: <message>` line per problem. */
export class UsageFileError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "UsageFileError";
    this.issues = issues;
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The JSON objects among the lines of `text`; a line that is no JSON object is skipped. */
function jsonLines(text: string): Json[] {
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const value: unknown = JSON.parse(line);
      return isObject(value) ? [value] : [];
    } catch {
      return [];
    }
  });
}

/** `value` when it is a non-negative integer, else 0. */
function tokens(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** One model call's counts as both harnesses' records reduce to; `cost` null for none. */
interface Call {
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number | null;
}

/**
 * Claude Code's transcript: each `type: "assistant"` line with `message.usage`. It writes one line
 * per content block of a message, each with the message's `id` and usage; the last line of an id
 * counts, once.
 */
function claudeCalls(lines: readonly Json[]): Call[] {
  const byId = new Map<string, Call>();
  let unnamed = 0;
  for (const line of lines) {
    const message = line.message;
    if (line.type !== "assistant" || !isObject(message) || !isObject(message.usage)) continue;
    if (typeof message.model !== "string" || message.model === "") continue;
    const { usage } = message;
    const id = typeof message.id === "string" ? message.id : `#${String((unnamed += 1))}`;
    byId.set(id, {
      model: message.model,
      input: tokens(usage.input_tokens),
      output: tokens(usage.output_tokens),
      cacheRead: tokens(usage.cache_read_input_tokens),
      cacheWrite: tokens(usage.cache_creation_input_tokens),
      cost: null,
    });
  }
  return [...byId.values()];
}

/** An omp `usage` object's counts and its `cost.total` (null when that is no number). */
function ompCall(model: string, usage: Json): Call {
  const total = isObject(usage.cost) ? usage.cost.total : undefined;
  return {
    model,
    input: tokens(usage.input),
    output: tokens(usage.output),
    cacheRead: tokens(usage.cacheRead),
    cacheWrite: tokens(usage.cacheWrite),
    cost: typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : null,
  };
}

/**
 * omp's session file (`omp://session.md`): each `type: "message"` entry whose `message.role` is
 * `assistant`, and each `type: "model_usage"` entry (model calls outside the transcript: titles,
 * compaction, judgments). Every entry counts, also those of branches the session left: their
 * tokens were spent.
 */
function ompCalls(lines: readonly Json[]): Call[] {
  return lines.flatMap((line) => {
    const source = line.type === "message" ? line.message : line;
    if (!isObject(source) || !isObject(source.usage)) return [];
    if (line.type === "message" && source.role !== "assistant") return [];
    if (line.type !== "message" && line.type !== "model_usage") return [];
    if (typeof source.model !== "string" || source.model === "") return [];
    return [ompCall(source.model, source.usage)];
  });
}

const used = (call: Call): boolean =>
  call.input + call.output + call.cacheRead + call.cacheWrite > 0 || (call.cost ?? 0) > 0;

/**
 * The totals of one session file of `harness` per model, in the order of each model's first call
 * that used tokens. A call without tokens and cost (Claude Code's `<synthetic>` error messages) is
 * left out; a line of another shape is skipped, never thrown on. A model's `cost` is the sum of
 * its calls' costs, or null when one of them reported none.
 */
export function sessionUsage(harness: UsageHarness, text: string): ModelUsage[] {
  const lines = jsonLines(text);
  const calls = (harness === "claude" ? claudeCalls(lines) : ompCalls(lines)).filter(used);
  const totals = new Map<string, ModelUsage>();
  for (const call of calls) {
    const sum = totals.get(call.model);
    if (sum === undefined) {
      totals.set(call.model, { ...call });
      continue;
    }
    totals.set(call.model, {
      model: call.model,
      input: sum.input + call.input,
      output: sum.output + call.output,
      cacheRead: sum.cacheRead + call.cacheRead,
      cacheWrite: sum.cacheWrite + call.cacheWrite,
      cost: sum.cost === null || call.cost === null ? null : sum.cost + call.cost,
    });
  }
  return [...totals.values()];
}

/** `line` as the text of one usage-file line, validated; throws `UsageFileError` when invalid. */
export function usageLine(line: UsageLine): string {
  const result = usageLineSchema.safeParse(line);
  if (!result.success) throw new UsageFileError(issueLines(result.error.issues));
  return `${JSON.stringify(result.data)}\n`;
}

/**
 * The lines of a usage file, in order. Throws `UsageFileError` naming each bad line by number: a
 * line that is no JSON, does not match the line schema, or repeats a harness's session.
 */
export function parseUsageFile(text: string): UsageLine[] {
  const parsed: UsageLine[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;
    const where = `line ${String(index + 1)}`;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      issues.push(`${where}: not JSON`);
      return;
    }
    const result = usageLineSchema.safeParse(value);
    if (!result.success) {
      issues.push(...issueLines(result.error.issues).map((issue) => `${where}: ${issue}`));
      return;
    }
    const key = `${result.data.harness}\0${result.data.session}`;
    if (seen.has(key)) issues.push(`${where}: session ${result.data.session} is listed twice`);
    seen.add(key);
    parsed.push(result.data);
  });
  if (issues.length > 0) throw new UsageFileError(issues);
  return parsed;
}

/**
 * The usage file `text` (null: none yet) with `line` in it: the line of the same harness and
 * session replaced in its place, else appended. A session that stops again keeps one line with its
 * latest totals. Throws `UsageFileError` for an invalid `text` or `line`.
 */
export function withSessionLine(text: string | null, line: UsageLine): string {
  const next = usageLine(line);
  const lines = text === null ? [] : parseUsageFile(text);
  const at = lines.findIndex(
    (existing) => existing.harness === line.harness && existing.session === line.session,
  );
  const rendered = lines.map((existing) => usageLine(existing));
  if (at === -1) rendered.push(next);
  else rendered[at] = next;
  return rendered.join("");
}
