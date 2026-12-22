import { resolve } from "node:path";
import { levelTable, renderCockpitOverview } from "@aletha/core";
import type { CockpitLinks, Html } from "@aletha/core";
import { judgeLevels } from "../level/index.ts";
import { readSummary } from "../metrics/index.ts";
import { writePageFile } from "./files.ts";
import { cockpitContext, dayOf, guarded } from "./repository.ts";
import type { CockpitContext } from "./repository.ts";

const COMMAND = "cockpit page";

/** Days the lines of the page show. */
export const TREND_DAYS = 30;

export interface PageOptions {
  readonly out: string;
  readonly github?: string;
  readonly on?: string;
  readonly ref: string;
}

/** The page alone: no other page is written next to it. */
const NO_LINKS: CockpitLinks = { overview: null, queue: null, pull: () => null };

interface OverviewOptions {
  readonly on: string;
  readonly ref: string;
  readonly github: string | undefined;
  /** The running cockpit's button that fetches the merged pull requests again. */
  readonly refresh?: Html;
}

/**
 * The overview of the day `on` as HTML, from the reader and the judgement `aletha level` uses with
 * its default window and sample, over the last `TREND_DAYS` days.
 */
export function overviewPage(
  { on, ref, github, refresh }: OverviewOptions,
  links: CockpitLinks,
  cwd: string,
): string {
  const { windowDays, minSample } = levelTable();
  const input = { until: on, window: windowDays, days: TREND_DAYS, minSample };
  const summary = readSummary(ref, input, cwd, github ?? null);
  const last = summary.rows.at(-1);
  if (last === undefined) throw new Error("cockpit page: the summary has no row");
  const { evaluation, effective } = judgeLevels(summary, last, cwd);
  const snapshot = summary.snapshot?.line ?? null;
  const { rows } = summary;
  const button = refresh === undefined ? {} : { refresh };
  return renderCockpitOverview({ evaluation, effective, rows, snapshot, links, ...button });
}

/** `aletha cockpit page --out <file>`: writes the overview; returns the exit code. */
export function runPage(options: PageOptions, context: CockpitContext = cockpitContext()) {
  return guarded(context, () => {
    const on = dayOf(COMMAND, options.on, context);
    const text = overviewPage(
      { on, ref: options.ref, github: options.github },
      NO_LINKS,
      context.cwd,
    );
    writePageFile(COMMAND, resolve(context.cwd, options.out), options.out, text);
    context.log(`page: ${options.out}`);
  });
}
