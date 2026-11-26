import { DriveWebError } from "./failure.ts";
import { startNamed, stopNamed } from "./media.ts";
import { run } from "./session.ts";
import type { Context } from "./session.ts";

// `aletha drive web perf start|stop` and `metrics`: the performance half of V-2, over the Chrome
// DevTools Protocol that Playwright's Chromium API reaches (`Tracing`, `HeapProfiler`,
// `Performance`). Every function sent to Playwright's `run-code` is fixed here. The caller
// chooses one thing in them, the trace's file name, which is a checked drive name that Aletha
// joins to the output directory and writes into the function as a JSON string. No counter name
// and no `--max` value is sent anywhere: budgets are judged in this process.

/** Stops Chrome's trace; Playwright writes it to the path the start named. */
const PERF_STOP = "async page => { await page.context().browser().stopTracing(); }";

/**
 * Reads the page's counters on a CDP session of its own. The collection comes first because
 * Chromium counts objects that are garbage but not collected yet: without it a fresh page read 4
 * documents and 55 nodes, with it 1 and 41 in every read (docs/architecture/drive.md).
 */
const READ_COUNTERS =
  "async page => { const session = await page.context().newCDPSession(page); try { await session.send('HeapProfiler.collectGarbage'); await session.send('Performance.enable'); const { metrics } = await session.send('Performance.getMetrics'); return metrics; } finally { await session.detach(); } }";

/** The counters `metrics` prints, in this order: what the page holds, not what it did. */
const COUNTERS = [
  "Documents",
  "Frames",
  "JSEventListeners",
  "LayoutObjects",
  "Nodes",
  "Resources",
  "JSHeapUsedSize",
  "JSHeapTotalSize",
] as const;
type Counter = (typeof COUNTERS)[number];

/** Printed, but no budget: what V8 reserved moves in steps while the page holds the same. */
const UNBUDGETED: Counter = "JSHeapTotalSize";
const BUDGETED: readonly string[] = COUNTERS.filter((name) => name !== UNBUDGETED);

/** One `--max <Name>=<n>`: the counter may be at most `max`. */
interface Budget {
  readonly name: Counter;
  readonly max: number;
}

/** `Name=number`: any name without `=`, then up to 15 digits (a whole number JS holds exactly). */
const BUDGET = /^([^=]*)=(\d{1,15})$/;

/** The budget one `--max` value sets; throws for a malformed one and for a name without budget. */
function parseBudget(value: string): Budget {
  const [, name, max] = BUDGET.exec(value) ?? [];
  if (name === undefined || max === undefined) {
    throw new DriveWebError(
      `--max takes Name=number, e.g. Nodes=1500, got ${JSON.stringify(value)}`,
    );
  }
  if (name === UNBUDGETED) {
    throw new DriveWebError(
      `--max takes no budget for ${UNBUDGETED} (what V8 reserved, not what the page holds); budget JSHeapUsedSize`,
    );
  }
  if (!BUDGETED.includes(name)) {
    throw new DriveWebError(
      `--max names no counter ${JSON.stringify(name)}; the counters that take a budget are ${BUDGETED.join(", ")}`,
    );
  }
  return { name: name as Counter, max: Number(max) };
}

/** The budgets of every `--max`, checked before any Playwright call; throws at the first bad one. */
export function parseBudgets(values: readonly string[]): Budget[] {
  return values.map(parseBudget);
}

/** A counter as `Performance.getMetrics` lists it: a name and a non-negative number. */
function isCounter(entry: unknown): entry is { name: string; value: number } {
  if (typeof entry !== "object" || entry === null) return false;
  const { name, value } = entry as { name?: unknown; value?: unknown };
  return typeof name === "string" && typeof value === "number" && value >= 0;
}

/**
 * The counters in the first line of Playwright's `run-code` answer, which is the returned list as
 * JSON; what follows it (the child's stderr) is not the answer. Refused unless all of `COUNTERS`
 * are there, so a changed Chromium cannot pass a budget with a counter that was never read.
 */
function countersOf(answer: string): Record<Counter, number> {
  const [first = ""] = answer.trim().split("\n");
  let listed: unknown;
  try {
    listed = JSON.parse(first);
  } catch {
    listed = undefined;
  }
  const read = new Map(
    (Array.isArray(listed) ? listed : []).filter(isCounter).map(({ name, value }) => [name, value]),
  );
  const missing = COUNTERS.filter((name) => !read.has(name));
  if (missing.length > 0) {
    throw new DriveWebError(
      `unexpected answer from \`playwright cli run-code\`: no counter ${missing.join(", ")} in "${first.slice(0, 80)}"; Aletha expects Playwright 1.65.1`,
    );
  }
  return Object.fromEntries(COUNTERS.map((name) => [name, read.get(name)])) as Record<
    Counter,
    number
  >;
}

/** Starts Chrome's performance trace of the page into `<out>/<name>.json`. */
export function perfStart(ctx: Context): void {
  startNamed(ctx, "perf", (file) => [
    "run-code",
    `async page => { await page.context().browser().startTracing(page, { path: ${JSON.stringify(file)} }); }`,
  ]);
}

/** Stops the performance trace into the one JSON file Chrome DevTools' Performance panel loads. */
export function perfStop(ctx: Context): void {
  stopNamed(ctx, "perf", () => ["run-code", PERF_STOP]);
}

/**
 * Collects garbage, prints each counter as `<Name> <value>`, then refuses with every counter
 * that is above its `--max`. The lines are printed either way: they are what was measured.
 */
export function metrics(ctx: Context): void {
  const budgets = parseBudgets(ctx.max);
  const read = countersOf(run(ctx, ["run-code", READ_COUNTERS]));
  for (const name of COUNTERS) console.log(`${name} ${String(read[name])}`);
  const over = budgets
    .filter(({ name, max }) => read[name] > max)
    .map(({ name, max }) => `${name} is ${String(read[name])} (max ${String(max)})`);
  if (over.length > 0) throw new DriveWebError(`metric over --max: ${over.join(", ")}`);
}
