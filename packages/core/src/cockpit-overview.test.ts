import { describe, expect, it } from "vitest";
import { cockpitCsp } from "./cockpit-html.ts";
import { renderCockpitOverview } from "./cockpit-overview.ts";
import { COCKPIT_COLOURS, COCKPIT_STYLE } from "./cockpit-style.ts";
import { effectiveLevel } from "./level-effective.ts";
import { levelTable } from "./level-table.ts";
import { evaluateLevels, levelText } from "./level.ts";
import type { LevelSignals } from "./level.ts";
import { summaryRows, summarySpec } from "./metrics-summary.ts";
import type { SummaryRow } from "./metrics-summary.ts";
import { REPO_SIGNALS } from "./repo-signals.ts";
import { summaryText } from "./metrics-summary-text.ts";

const spec = summarySpec({ until: "2026-12-21", window: 30, days: 3, minSample: 1 });

/** Three days: nothing measured, then two with values; the last is the judged one. */
const rows: SummaryRow[] = summaryRows([], spec).map((row, day) =>
  day === 0
    ? row
    : {
        ...row,
        changes: 40 + day,
        evidence_changes: 38,
        evidence_share: 0.9268,
        revert_rate: day === 1 ? 0.0123 : 0.0244,
        ci_runs: 100,
        flake_rate: 0.0101,
        lead_time_n: 40,
        lead_time_p50_hours: 3.4,
        lead_time_p90_hours: 21.7,
        cost_per_change_usd: 1.2345,
      },
);
const [, , last] = rows as [SummaryRow, SummaryRow, SummaryRow];

const HOSTILE = '<script>alert(1)</script> "class" & \u001b[31mred';

const signals = (detail: string): LevelSignals =>
  Object.fromEntries(
    REPO_SIGNALS.map((signal, i) => [signal, { value: i % 2, detail }]),
  ) as LevelSignals;

/** The page without the blanks of its source, which no browser shows. */
const flat = (page: string) => page.replace(/\s+/g, " ").replace(/ ?(<[^>]+>) ?/g, "$1");

/** The page of the last row with `detail` as every signal's, and what `aletha level` prints. */
function overview(detail = ".aletha/corrections.jsonl: a gate rule") {
  const evaluation = evaluateLevels(levelTable(), last, signals(detail));
  const policy = { level: { confirmed: 2, confirmedBy: HOSTILE, confirmedAt: "2026-12-01" } };
  const effective = effectiveLevel({ evaluation, policy, on: last.date });
  const links = { overview: "/", queue: "/queue", pull: () => null };
  const page = renderCockpitOverview({ evaluation, effective, rows, snapshot: null, links });
  return { evaluation, page: flat(page), text: levelText(evaluation, last, effective) };
}

const unescaped = (page: string) =>
  page
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

describe("the overview shows what the commands print", () => {
  it("holds every criterion with its status and the words of `aletha level`", () => {
    const { evaluation, page, text } = overview();
    const shown = unescaped(page);
    const lines = text.split("\n").filter((line) => line.startsWith("  ["));
    const criteria = evaluation.levels.flatMap((level) => level.criteria);
    expect(lines).toHaveLength(criteria.length);
    for (const [i, line] of lines.entries()) {
      const { text: name = "", status = "" } = criteria[i] ?? {};
      const reading = line.slice(`  [${status}] ${name}: `.length);
      const row = shown.slice(shown.indexOf(`<th scope="row">${name}</th>`)).split("</tr>")[0];
      expect(row).toContain(`>${status}</span>`);
      expect(row).toContain(`<td>${reading}</td>`);
    }
  });

  it("holds the demotion rule and every number with the decimals of `metrics summary`", () => {
    const { page } = overview();
    const shown = unescaped(page);
    expect(shown).toContain("<td>revert_rate 0.0244 > 0.02</td>");
    expect(shown).toContain("caps the level at 2");
    const printed = summaryText([last], spec);
    for (const value of ["0.0244", "0.9268"]) {
      expect(printed).toContain(value);
      expect(shown).toContain(`<p class="value">${value}</p>`);
    }
    for (const value of ["0.0101", "3.4", "21.7", "1.2345"]) {
      expect(shown).toContain(`<p class="value">${value}</p>`);
    }
  });

  it("gives every point of a line as text, and says where a day has no value", () => {
    const table = overview().page.split("Revert rate by day")[2] ?? "";
    const body = table.slice(0, table.indexOf("</table>"));
    expect(
      [...body.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)].map((m) => m.slice(1)),
    ).toEqual([
      ["2026-12-21", "0.0244"],
      ["2026-12-20", "0.0123"],
      ["2026-12-19", "not measured"],
    ]);
  });

  it("shows the volume as context and no goal", () => {
    expect(overview().page).toMatch(
      /42 changes were merged in these 30 days\. This number is no goal/,
    );
  });
});

describe("the page is one safe document", () => {
  it("shows markup and control characters of a detail and a login as text", () => {
    const { page } = overview(HOSTILE);
    expect(page).not.toContain("<script");
    expect(page).not.toContain("\u001b");
    expect(page).toContain(
      "&lt;script&gt;alert(1)&lt;/script&gt; &quot;class&quot; &amp; \\u{1b}[31mred",
    );
  });

  it("loads nothing from elsewhere and has no script, handler, inline style or form", () => {
    const { page } = overview();
    const [head = "", body = ""] = page.split("<body>");
    expect(head).toContain(`content="${cockpitCsp()}"`.replaceAll("'", "&#39;"));
    expect(cockpitCsp()).toMatch(
      /^default-src 'none'; style-src 'sha256-[\w+/]{43}='; img-src data:/,
    );
    expect(page).not.toMatch(/\bsrc=|@import|url\(|http:/);
    expect(body).not.toMatch(/<(?:script|form|iframe|object|embed|link|style)\b|\son\w+=|\sstyle=/);
    expect(page.match(/<style>/g)).toHaveLength(1);
  });

  it("has landmarks, one h1, headings in order and a scope on every table header", () => {
    const { page } = overview();
    for (const landmark of ["<header", "<nav", "<main"]) {
      expect(page.split(landmark)).toHaveLength(2);
    }
    const levels = [...page.matchAll(/<h([1-6])/g)].map((match) => Number(match[1]));
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    expect(levels.every((level, i) => level <= (levels[i - 1] ?? 0) + 1)).toBe(true);
    expect(page.match(/<th(?! scope="(?:col|row)")[ >]/g)).toBeNull();
    const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/** The relative luminance of WCAG 2.1 for `#rrggbb`. */
function luminance(colour: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe("the colours", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it.each(["light", "dark"] as const)("reach AA on every surface they stand on in %s", (scheme) => {
    const { ground, slab, band, ...colours } = COCKPIT_COLOURS[scheme];
    const weak = Object.entries(colours).flatMap(([name, colour]) => {
      const surfaces = name.startsWith("band-") ? [band] : [ground, slab];
      // 1.4.3 for text; 1.4.11 for the lines around lamps and tables.
      const needed = name === "line" ? 3 : 4.5;
      return surfaces.some((surface) => contrast(colour, surface) < needed) ? [name] : [];
    });
    expect(weak).toEqual([]);
  });

  it("come from the table alone: the style sheet names no other colour", () => {
    const declared = Object.values(COCKPIT_COLOURS).flatMap((scheme) => Object.values(scheme));
    const used = COCKPIT_STYLE.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
    expect(used.filter((colour) => !declared.includes(colour))).toEqual([]);
    expect(COCKPIT_STYLE).not.toMatch(/rgb|hsl|(?<!-)\b(?:white|black|red|green)\b(?!-)/);
  });
});
