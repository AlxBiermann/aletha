import { cockpitPage, html, lamps, points, table } from "./cockpit-html.ts";
import type { CockpitLinks, Html, Lamp } from "./cockpit-html.ts";
import { effectiveLines } from "./level-effective.ts";
import type { EffectiveLevel } from "./level-effective.ts";
import { criterionReading, levelWindow, triggerReading } from "./level.ts";
import type { CriterionStatus, LevelEvaluation, LevelResult, TriggerResult } from "./level.ts";
import { cell } from "./metrics-summary.ts";
import type { SummaryColumn, SummaryRow } from "./metrics-summary.ts";

// The cockpit's overview (K-1, K-2): the levels with their criteria and the numbers over the last
// days, as one HTML page. It is rendered from what `aletha level` and `aletha metrics summary`
// compute, in their words and decimals, and computes no value of its own.
// docs/architecture/maturity-levels.md, "The overview page".

export interface OverviewInput {
  /** The levels judged for the last row. */
  readonly evaluation: LevelEvaluation;
  readonly effective: EffectiveLevel;
  /** One row per day, oldest first; the last is the judged day. */
  readonly rows: readonly SummaryRow[];
  /** The line that names the `--github` snapshot; null without one. */
  readonly snapshot: string | null;
  readonly links: CockpitLinks;
  /** The button of the running cockpit that fetches the merged pull requests again. */
  readonly refresh?: Html;
}

type NumberColumn = Exclude<SummaryColumn, "date">;

/** A K-2 number: its column, its name, and what the number says. */
interface Metric {
  readonly column: NumberColumn;
  readonly name: string;
  readonly means: string;
}

const METRICS: readonly Metric[] = [
  {
    column: "trust_rate",
    name: "Trust quota",
    means: "Share of merged changes nobody reviewed by diff and nobody reverted within 14 days.",
  },
  {
    column: "revert_rate",
    name: "Revert rate",
    means: "Share of merged changes that were taken back.",
  },
  {
    column: "evidence_share",
    name: "Evidence share",
    means: "Share of merged changes with a passing evidence bundle.",
  },
  {
    column: "flake_rate",
    name: "Flake rate",
    means: "Share of CI attempts that failed and passed again on the same commit.",
  },
  {
    column: "lead_time_p50_hours",
    name: "Lead time, median",
    means: "Hours from a change's first commit to its merge.",
  },
  {
    column: "lead_time_p90_hours",
    name: "Lead time, 90th percentile",
    means: "Hours nine of ten changes stay below.",
  },
  {
    column: "cost_per_change_usd",
    name: "Cost per change",
    means: "US dollars of tokens per merged change.",
  },
];

const LAMPS: Readonly<Record<CriterionStatus, Lamp>> = {
  met: "go",
  open: "hold",
  "not measured": "off",
};

const STATUS: Readonly<Record<CriterionStatus, Html>> = {
  met: html`<span class="state go">met</span>`,
  open: html`<span class="state hold">open</span>`,
  "not measured": html`<span class="state quiet">not measured</span>`,
};

const TRIGGER_CLASS: Readonly<Record<TriggerResult["status"], string>> = {
  triggered: "hold",
  "not triggered": "go",
  "not measured": "quiet",
  "sample too small": "quiet",
};

function levelSection({ level, name, unlocks, criteria }: LevelResult): Html {
  const met = criteria.filter(({ status }) => status === "met").length;
  const summary =
    criteria.length === 0
      ? "No criteria defined."
      : `${String(met)} of ${String(criteria.length)} criteria met.`;
  const rows = criteria.map((criterion) => [
    criterion.text,
    STATUS[criterion.status],
    criterionReading(criterion),
  ]);
  const title = `Level ${String(level)}, ${name}`;
  return html`<div class="stack">
    <h3>${title}</h3>
    <p>${summary}${unlocks.length === 0 ? "" : ` Unlocks ${unlocks.join(", ")}.`}</p>
    ${criteria.length === 0 ? null : table(title, ["Criterion", "Status", "Measured"], rows)}
  </div>`;
}

function demotionSection({ demotion }: LevelEvaluation): Html {
  const verdict = demotion.triggered ? "Triggered" : "Not triggered";
  const rows = demotion.triggers.map((trigger) => [
    `${trigger.reads} ${trigger.op} ${String(trigger.threshold)}`,
    html`<span class="state ${TRIGGER_CLASS[trigger.status]}">${trigger.status}</span>`,
    triggerReading(trigger),
  ]);
  return html`<section aria-labelledby="demotion">
    <h2 id="demotion">Demotion rule</h2>
    <p>${verdict}: one trigger that holds caps the level at ${demotion.to}.</p>
    ${table("Demotion rule", ["Trigger", "Status", "Measured"], rows)}
  </section>`;
}

const WIDTH = 300;
const HEIGHT = 56;
const EDGE = 4;

/**
 * The values as a line from 0 to the highest one; a day without a value is a gap and a day alone
 * between gaps a square. Skipped by assistive technology: the table under it holds every number.
 */
function trend(values: readonly (number | null)[]): Html {
  const top = Math.max(...values.map((value) => value ?? 0)) || 1;
  const x = (day: number) => EDGE + (day * (WIDTH - 2 * EDGE)) / Math.max(1, values.length - 1);
  const y = (value: number) => HEIGHT - EDGE - (value * (HEIGHT - 2 * EDGE)) / top;
  const at = (day: number, value: number) => `${x(day).toFixed(1)} ${y(value).toFixed(1)}`;
  const known = (day: number) => (values[day] ?? null) !== null;
  const line = values
    .map((value, day) => (value === null ? "" : `${known(day - 1) ? "L" : "M"}${at(day, value)}`))
    .join("");
  const alone = values.flatMap((value, day) =>
    value === null || known(day - 1) || known(day + 1)
      ? []
      : [
          html`<rect
            x="${(x(day) - 2).toFixed(1)}"
            y="${(y(value) - 2).toFixed(1)}"
            width="4"
            height="4"
          />`,
        ],
  );
  return html`<svg
    class="trend"
    aria-hidden="true"
    width="${WIDTH}"
    height="${HEIGHT}"
    viewBox="0 0 ${WIDTH} ${HEIGHT}"
  >
    <line x1="0" y1="${HEIGHT - 1}" x2="${WIDTH}" y2="${HEIGHT - 1}" />
    <path d="${line}" />
    ${alone}
  </svg>`;
}

/** What the line shows, in words: how many days have a value, and between which values it runs. */
function trendText(rows: readonly SummaryRow[], column: NumberColumn): string {
  const days = `${String(rows.length)} ${rows.length === 1 ? "day" : "days"}`;
  const known = rows.filter((row) => row[column] !== null);
  if (known.length === 0) return `No value on any of the last ${days}.`;
  const sorted = [...known].sort((a, b) => Number(a[column]) - Number(b[column]));
  const [low, high] = [sorted[0], sorted.at(-1)].map((row) => (row ? cell(row, column) : ""));
  const some = known.length === rows.length ? "" : `, a value on ${String(known.length)}`;
  return `Last ${days}${some}: from ${low ?? ""} to ${high ?? ""}.`;
}

function figure({ column, name, means }: Metric, rows: readonly SummaryRow[]): Html {
  const last = rows.at(-1);
  const value = last === undefined ? "" : cell(last, column);
  const cells = [...rows].reverse().map((row) => [row.date, cell(row, column) || "not measured"]);
  return html`<div class="stack">
    <h3>${name}</h3>
    ${value === "" ? html`<p class="state quiet">not measured</p>` : html`<p class="value">${value}</p>`}
    ${trend(rows.map((row) => row[column]))}
    <p class="quiet">${means} ${trendText(rows, column)}</p>
    <details>
      <summary>${name} by day</summary>
      ${table(`${name} by day`, ["Day", column], cells)}
    </details>
  </div>`;
}

function numbersSection(rows: readonly SummaryRow[]): Html {
  const days = String(rows.at(-1)?.window_days ?? "");
  const unmeasured = METRICS.some(({ column }) => (rows.at(-1)?.[column] ?? null) === null);
  return html`<section aria-labelledby="numbers">
    <h2 id="numbers">Numbers</h2>
    <p>
      Each value covers the ${days} days that end on its day. Shares are fractions of 1, as
      <code>aletha metrics summary</code> prints them.
    </p>
    ${unmeasured ? html`<p class="quiet">What is not measured: <code>aletha metrics summary</code> with the same options says why. Most of it needs a snapshot of <code>aletha metrics fetch</code>.</p>` : null}
    <div class="numbers">${METRICS.map((metric) => figure(metric, rows))}</div>
  </section>`;
}

/** Pull-request volume as the PRD wants it shown: context, never a success. */
function contextSection(row: SummaryRow | undefined): Html {
  const changes = row === undefined ? "" : cell(row, "changes");
  return html`<section aria-labelledby="context">
    <h2 id="context">Context</h2>
    <p>
      ${changes || "An unknown number of"} changes were merged in these ${row?.window_days ?? null}
      days. This number is no goal: more changes are not better ones, and no level reads it.
    </p>
  </section>`;
}

function limitsSection({ signalLimits }: LevelEvaluation): Html | null {
  const limits = Object.entries(signalLimits);
  if (limits.length === 0) return null;
  const items = limits.map(([signal, limit]) => html`<strong>${signal}</strong>: ${limit}`);
  return html`<section aria-labelledby="limits">
    <h2 id="limits">What the levels do not show</h2>
    <p>Some criteria are read from files at the judged commit.</p>
    ${points(items)}
  </section>`;
}

/** `Level 2, Proven`, or that none is reached. */
function headingOf({ levels, reached }: LevelEvaluation): string {
  const level = levels.find((candidate) => candidate.level === reached);
  return level === undefined
    ? "No level reached yet"
    : `Level ${String(level.level)}, ${level.name}`;
}

/** The level field, the level in force, and the days and the snapshot it was judged on. */
function verdictHtml({ evaluation, effective, rows, snapshot }: OverviewInput): Html {
  const last = rows.at(-1);
  const window = last === undefined ? null : levelWindow(evaluation, last);
  const field = lamps(
    evaluation.levels.map(({ criteria }) => criteria.map(({ status }) => LAMPS[status])),
  );
  const judged =
    last === undefined || window === null
      ? ""
      : `Judged on ${last.date}, over ${String(window.days)} days from ${window.start}. `;
  return html`${field}
    <p>
      ${evaluation.capped ? "Capped by the demotion rule. " : ""}Level
      ${effectiveLines(effective)[0] ?? ""}
    </p>
    <p class="quiet">${judged}${snapshot ?? "Without a GitHub snapshot."}</p>`;
}

/** The overview page of the last of `rows`; see `OverviewInput`. */
export function renderCockpitOverview(input: OverviewInput): string {
  const { evaluation, rows, links, refresh } = input;
  return cockpitPage({
    title: "Overview",
    heading: headingOf(evaluation),
    current: "overview",
    links,
    forms: refresh !== undefined,
    verdict: html`${verdictHtml(input)} ${refresh ?? null}`,
    main: html`<section aria-labelledby="levels">
        <h2 id="levels">Levels</h2>
        <div class="stack wide">${evaluation.levels.map(levelSection)}</div>
      </section>
      ${demotionSection(evaluation)} ${numbersSection(rows)} ${contextSection(rows.at(-1))}
      ${limitsSection(evaluation)}`,
  });
}
