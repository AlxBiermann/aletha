import { z } from "zod";
import { hasCallFields, parseAdvisoryUsage } from "./advisory-usage.ts";
import type { AdvisoryUsage } from "./advisory-usage.ts";
import { EVIDENCE_ROOT, evidenceUsagePath } from "./evidence.ts";
import { issueLines } from "./github-snapshot.ts";
import { codexCalls } from "./session-usage-codex.ts";

// Token usage of an agent session (#256, #634): read from the harness's own session file as plain
// counts per model, and kept as one line per session in a usage file
// (`.aletha/evidence/<N>/usage.jsonl`). Pure: the caller reads and writes the files. Only the
// usage fields and the model name are read; no content of a session leaves this module.

/** The harnesses whose session files `sessionUsage` reads. */
export const USAGE_HARNESSES = ["claude", "omp", "codex"] as const;
export type UsageHarness = (typeof USAGE_HARNESSES)[number];

const count = z.int().nonnegative();

const modelUsageSchema = z.strictObject({
  model: z.string().min(1),
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  /** USD as the harness reported it; null when it reported none (Codex never does). */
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

/**
 * Invalid usage file or line. File problems start with `line <n>:`. Advisory errors use only
 * constant descriptions: even a field name can hold private text.
 */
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
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
    return isObject(value) ? [value] : [];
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
 * counts, once. The transcript reports no money per call.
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

/** A cost in USD when `value` is a finite non-negative number, else null. */
function usd(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Claude Code's own totals: the last `type: "cost-state"` line, which it writes when a session
 * ends, with `modelUsage[model]` (`inputTokens`, `outputTokens`, `cacheReadInputTokens`,
 * `cacheCreationInputTokens`, `costUSD`) for every model, also those of calls the transcript holds
 * no line for. It counts only when no assistant line follows it: a session that went on after it
 * (a resumed one) has calls it does not cover. With `hasUnknownModelCost` no cost is trusted.
 * Null when there is no such line.
 */
function claudeCostState(lines: readonly Json[]): Call[] | null {
  const at = lines.map((line) => line.type).lastIndexOf("cost-state");
  const state = lines[at];
  if (state === undefined || !isObject(state.modelUsage)) return null;
  if (lines.slice(at + 1).some((line) => line.type === "assistant")) return null;
  const unknownCost = state.hasUnknownModelCost === true;
  return Object.entries(state.modelUsage).flatMap(([model, usage]) => {
    if (model === "" || !isObject(usage)) return [];
    return [
      {
        model,
        input: tokens(usage.inputTokens),
        output: tokens(usage.outputTokens),
        cacheRead: tokens(usage.cacheReadInputTokens),
        cacheWrite: tokens(usage.cacheCreationInputTokens),
        cost: unknownCost ? null : usd(usage.costUSD),
      },
    ];
  });
}

/** An omp `usage` object's counts and its `cost.total` (null when that is no number). */
function ompCall(model: string, usage: Json): Call {
  return {
    model,
    input: tokens(usage.input),
    output: tokens(usage.output),
    cacheRead: tokens(usage.cacheRead),
    cacheWrite: tokens(usage.cacheWrite),
    cost: usd(isObject(usage.cost) ? usage.cost.total : undefined),
  };
}

/**
 * When an omp session file began as a copy of another session (a fork, or a move after another
 * process held its lease: the header has `parentSession`), the header's `timestamp` in ms; the
 * copied entries are older and were counted in the session they came from. Else null.
 */
function copiedBefore(lines: readonly Json[]): number | null {
  const header = lines.find((line) => line.type === "session");
  if (header?.parentSession === undefined) return null;
  const at = typeof header.timestamp === "string" ? Date.parse(header.timestamp) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

/** The model call an omp entry records: an assistant message or a `model_usage` entry; else null. */
function ompCallOf(line: Json): Call | null {
  const source = line.type === "message" ? line.message : line;
  if (!isObject(source) || !isObject(source.usage)) return null;
  if (line.type === "message" && source.role !== "assistant") return null;
  if (line.type !== "message" && line.type !== "model_usage") return null;
  if (typeof source.model !== "string" || source.model === "") return null;
  return ompCall(source.model, source.usage);
}

/** Whether an entry is older than `before` (null: the file copied nothing). */
function olderThan(line: Json, before: number | null): boolean {
  return (
    before !== null && typeof line.timestamp === "string" && Date.parse(line.timestamp) < before
  );
}

/**
 * omp's session file (`omp://session.md`): each `type: "message"` entry whose `message.role` is
 * `assistant`, and each `type: "model_usage"` entry (model calls outside the transcript: titles,
 * compaction, judgments). Entries of branches the session left count too: their tokens were
 * spent. In a file copied from another session, entries older than its header are that session's.
 */
function ompCalls(lines: readonly Json[]): Call[] {
  const before = copiedBefore(lines);
  return lines.flatMap((line) => {
    const call = ompCallOf(line);
    return call === null || olderThan(line, before) ? [] : [call];
  });
}

const used = (call: Call): boolean =>
  call.input + call.output + call.cacheRead + call.cacheWrite > 0 || (call.cost ?? 0) > 0;

/** The calls of a session file of `harness`; for Claude Code its own totals when they cover all. */
function callsOf(harness: UsageHarness, lines: readonly Json[]): Call[] {
  if (harness === "omp") return ompCalls(lines);
  if (harness === "codex") return codexCalls(lines);
  return claudeCostState(lines) ?? claudeCalls(lines);
}

/**
 * The totals of one session file of `harness` per model, in the order of each model's first call
 * that used tokens. A call without tokens and cost (Claude Code's `<synthetic>` error messages) is
 * left out; a line of another shape is skipped, never thrown on. A model's `cost` is the sum of
 * its calls' costs, or null when one of them reported none. Throws a `CodexUsageError` for a Codex
 * file whose counts contradict each other.
 */
export function sessionUsage(harness: UsageHarness, text: string): ModelUsage[] {
  const calls = callsOf(harness, jsonLines(text)).filter(used);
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

const INVALID_CALL = "invalid advisory usage";

/** One validated, canonical JSON line. No file I/O or call generation. */
export function advisoryUsageLine(line: AdvisoryUsage): string {
  const call = parseAdvisoryUsage(line);
  if (!call) throw new UsageFileError([INVALID_CALL]);
  return `${JSON.stringify(call)}\n`;
}

/** Preserve session diagnostics for legacy lines and incomplete headers without a payload. */
function sessionCandidate(value: Json): boolean {
  if (value.schema === 1) return !hasCallFields(value);
  return Object.keys(value).every((key) => key === "schema" || key === "at");
}

function addCall(
  calls: Map<string, AdvisoryUsage>,
  value: unknown,
  raw: string,
  issue?: number,
): string[] {
  const call = parseAdvisoryUsage(value, raw);
  if (!call) return [INVALID_CALL];
  if (issue !== undefined && call.issue !== issue)
    return ["advisory usage belongs to another ticket"];
  const first = calls.get(call.callId);
  if (!first) calls.set(call.callId, call);
  // Both objects came through the same strict schema, in schema key order.
  else if (JSON.stringify(first) !== JSON.stringify(call)) return ["conflicting advisory call ID"];
  return [];
}

function readLine(
  raw: string,
  latest: Map<string, UsageLine>,
  calls: Map<string, AdvisoryUsage>,
  issue?: number,
): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return ["not JSON"];
  }
  if (isObject(value) && !sessionCandidate(value)) return addCall(calls, value, raw, issue);
  const result = usageLineSchema.safeParse(value);
  if (!result.success) return issueLines(result.error.issues);
  const line = result.data;
  latest.set(`${line.harness}\0${line.session}`, line);
  return [];
}

const MAX_PROBLEMS = 20;

/**
 * Validate the entire append-only file, checking calls against the containing issue when known.
 * First appearance orders both projections. Sessions update; calls can only replay unchanged.
 */
export function parseUsageRecords(text: string, issue?: number) {
  const latest = new Map<string, UsageLine>();
  const calls = new Map<string, AdvisoryUsage>();
  const issues: string[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    if (raw.trim() === "") continue;
    for (const problem of readLine(raw, latest, calls, issue)) {
      const where = `line ${String(index + 1)}`;
      if (issues.length === MAX_PROBLEMS) {
        throw new UsageFileError([...issues, `${where}: further problems omitted`]);
      }
      issues.push(`${where}: ${problem}`);
    }
  }
  if (issues.length > 0) throw new UsageFileError(issues);
  return { sessions: [...latest.values()], calls: [...calls.values()] };
}

/** The latest snapshot per (harness, session), never advisory calls. A bad line voids the file. */
export function parseUsageFile(text: string, issue?: number): UsageLine[] {
  return parseUsageRecords(text, issue).sessions;
}

/**
 * Problems of the `usage.jsonl` text of `issue`'s bundle under `root`, each starting with its
 * path: every line `parseUsageFile` refuses. None for a valid file.
 */
export function usageFileIssues(issue: number, text: string, root = EVIDENCE_ROOT): string[] {
  try {
    parseUsageRecords(text, issue);
    return [];
  } catch (error) {
    if (!(error instanceof UsageFileError)) throw error;
    return error.issues.map((problem) => `${evidenceUsagePath(issue, root)}: ${problem}`);
  }
}
