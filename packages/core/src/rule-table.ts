// The enforcement table of `AGENTS.md` (L-3): a block between two markers that says for each rule
// what enforces it, kept from the correction queue. A rule without an enforcer that exists is
// marked and gets one queue entry. Pure: the caller reads and writes the files.
// docs/architecture/correction-loop.md, "The enforcement table".
import { RULE_WITHOUT_ENFORCER, isReservedClass, queueAppendix } from "./correction.ts";
import type { Correction } from "./correction.ts";
import { enforcerExists } from "./rule-enforcers.ts";
import type { EnforcerFacts } from "./rule-enforcers.ts";

export const RULES_START = "<!-- aletha:rules -->";
export const RULES_END = "<!-- /aletha:rules -->";
const HEADER = ["Rule", "Enforced by"] as const;
const NONE = "**none**";
const QUEUE_NOTE =
  "a rule without an enforcer that exists: add the check that enforces it, or delete the rule";
const REMOVED = "the rule was removed";

/** One row: the rule's text, the queue class it stands for, and its enforcers as written. */
export interface RuleRow {
  readonly rule: string;
  /** The class the row was made from; null for a row a person added. */
  readonly class: string | null;
  /** The second cell without its mark. */
  readonly enforcers: string;
}

/** A file whose block cannot be used; `issues` holds one `<line>: <problem>` or problem per line. */
export class RuleTableError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "RuleTableError";
    this.issues = issues;
  }
}

/** The text around the block, and the block's lines with the number of the first. */
interface Split {
  readonly before: string;
  readonly block: readonly string[];
  readonly first: number;
  readonly after: string;
  readonly eol: string;
}

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Whether `text` holds a marker of the block, on a line of its own. */
export function hasRuleTable(text: string): boolean {
  return linesOf(text).some((line) => [RULES_START, RULES_END].includes(line.trim()));
}

/** Splits `text` at its one pair of markers, each on a line of its own; both stay outside. */
function splitBlock(text: string): Split {
  const lines = linesOf(text);
  const at = (marker: string) => lines.flatMap((line, i) => (line.trim() === marker ? [i] : []));
  const [starts, ends] = [at(RULES_START), at(RULES_END)];
  const [start = -1] = starts;
  const [end = -1] = ends;
  if (starts.length === 0 && ends.length === 0) {
    throw new RuleTableError([
      `has no lines ${RULES_START} and ${RULES_END}: add them where the table belongs`,
    ]);
  }
  if (starts.length !== 1 || ends.length !== 1 || end < start) {
    const found = [...starts.map((i) => [i, RULES_START]), ...ends.map((i) => [i, RULES_END])];
    const where = found.map(([i, marker]) => `line ${String(Number(i) + 1)} ${String(marker)}`);
    throw new RuleTableError([
      `needs exactly one ${RULES_START} and after it one ${RULES_END}; it has ${where.join(", ")}`,
    ]);
  }
  return {
    before: lines.slice(0, start + 1).join(""),
    block: lines.slice(start + 1, end).map((line) => line.replace(/\r?\n$/, "")),
    first: start + 2,
    after: lines.slice(end).join(""),
    eol: lines[start]?.endsWith("\r\n") === true ? "\r\n" : "\n",
  };
}

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

const CLASS_MARK = /\s*<!-- class: ([a-z0-9]+(?:-[a-z0-9]+)*) -->$/;

function rowOf(line: string, n: number): RuleRow {
  const cells = cellsOf(line);
  const [first = "", second = ""] = cells;
  if (!line.trim().startsWith("|") || cells.length !== 2 || first === "") {
    throw new RuleTableError([
      `line ${String(n)}: is no row "| rule | enforcers |" of the table; correct it or move it out of the block`,
    ]);
  }
  return {
    rule: first.replace(CLASS_MARK, ""),
    class: CLASS_MARK.exec(first)?.[1] ?? null,
    enforcers: second.startsWith(NONE) ? second.slice(NONE.length).trim() : second,
  };
}

/** The rows of the block: none for an empty one, else those below its header and separator. */
function parseRows({ block, first }: Split): RuleRow[] {
  const lines = block
    .map((text, i) => ({ text, n: first + i }))
    .filter(({ text }) => text.trim() !== "");
  const [header, separator, ...rows] = lines;
  if (header === undefined) return [];
  const headed =
    cellsOf(header.text).join() === HEADER.join() && /^\|?[\s:|-]+$/.test(separator?.text ?? "");
  if (!headed) {
    throw new RuleTableError([
      `line ${String(header.n)}: the block starts with the header "| ${HEADER.join(" | ")} |" and its separator row, or is empty`,
    ]);
  }
  return rows.map(({ text, n }) => rowOf(text, n));
}

/** The enforcers a cell names: its code spans. */
const tokensOf = (cell: string): string[] =>
  [...cell.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1]?.replaceAll("\\|", "|") ?? []);

const isReal = (cell: string, facts: EnforcerFacts): boolean => {
  const tokens = tokensOf(cell);
  return tokens.length > 0 && tokens.every((token) => enforcerExists(token, facts));
};

/** `text` as one table cell that starts no comment. */
const cellText = (text: string): string =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<!\\)\|/g, "\\|")
    .replaceAll("<!--", "&lt;!--");

/** The rows as Markdown, padded as Prettier pads a table, a rule without a real enforcer marked. */
export function renderRules(rows: readonly RuleRow[], facts: EnforcerFacts): string[] {
  const cells = rows.map((row): readonly [string, string] => [
    row.class === null ? row.rule : `${row.rule} <!-- class: ${row.class} -->`,
    isReal(row.enforcers, facts) ? row.enforcers : `${NONE} ${row.enforcers}`.trim(),
  ]);
  const width = (column: 0 | 1) =>
    Math.max(...[HEADER, ...cells].map((row) => Array.from(row[column]).length));
  const widths = [width(0), width(1)];
  const line = (row: readonly string[]) =>
    `| ${row.map((cell, i) => cell + " ".repeat((widths[i] ?? 0) - Array.from(cell).length)).join(" | ")} |`;
  return [line(HEADER), `| ${widths.map((n) => "-".repeat(n)).join(" | ")} |`, ...cells.map(line)];
}

/** The later of two entries by date; of one date the one further down the queue. */
const newest = (entries: readonly Correction[]): Correction | undefined =>
  entries.reduce<Correction | undefined>(
    (last, entry) => (last === undefined || entry.date >= last.date ? entry : last),
    undefined,
  );

/**
 * The enforcers a queue entry's `rule` names, as code spans: its `gate:`, `ci:` and `hook:` words
 * and the files that are there. Without any, the words that look like a path, which are then
 * marked. The rest of the sentence is no enforcer.
 */
function enforcersOf(rule: string, facts: EnforcerFacts): string {
  const words = rule
    .split(/\s+/)
    .map((word) => word.replace(/^[`("'[<]+|[`)"'\]>,;:.]+$/g, ""))
    .filter((word) => word !== "" && !word.includes("://"));
  const named = words.filter((word) => /^(?:gate|ci|hook):./.test(word) || facts.isFile(word));
  const found = named.length > 0 ? named : words.filter((word) => /[./]/.test(word));
  return [...new Set(found)].map((word) => `\`${word.replaceAll("|", "\\|")}\``).join(" ");
}

/**
 * `rows` with one row per queue class that has an entry with a `rule`: a class's row keeps its
 * text and takes the enforcers of the newest such entry; a class without a row gets one with the
 * note of its newest entry, after the rows that are there.
 */
function withClasses(
  rows: readonly RuleRow[],
  entries: readonly Correction[],
  facts: EnforcerFacts,
): RuleRow[] {
  const classes = new Map<string, Correction[]>();
  for (const entry of entries) {
    if (isReservedClass(entry.class) || entry.class === RULE_WITHOUT_ENFORCER) continue;
    classes.set(entry.class, [...(classes.get(entry.class) ?? []), entry]);
  }
  const wanted = [...classes].flatMap(([name, of]) => {
    const rule = newest(of.filter((entry) => entry.rule !== null))?.rule ?? null;
    const note = newest(of)?.note ?? "";
    return rule === null
      ? []
      : [{ rule: cellText(note), class: name, enforcers: enforcersOf(rule, facts) }];
  });
  const kept = rows.map((row) => {
    const fresh = row.class === null ? undefined : wanted.find((want) => want.class === row.class);
    return fresh === undefined ? row : { ...row, enforcers: fresh.enforcers };
  });
  return [...kept, ...wanted.filter((want) => !rows.some((row) => row.class === want.class))];
}

/** The lines of `text` outside fenced code. */
function unfenced(text: string): string[] {
  let fence: string | null = null;
  return text.split(/\r?\n/).filter((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && marker !== undefined) fence = marker;
    else if (fence === null) return true;
    else if (marker?.startsWith(fence) === true) fence = null;
    return false;
  });
}

/** The lines of `text` under its `## Rules` headings, up to the next heading of that level. */
function underRules(text: string): string[] {
  let inside = false;
  return unfenced(text).filter((line) => {
    if (/^#{1,2} /.test(line)) inside = /^## Rules\b/.test(line);
    return inside;
  });
}

/**
 * The bullets under a `## Rules` heading that name no enforcer that exists, each as one line. Only
 * `gate:`, `ci:` and `hook:` count here: a path in a sentence is mostly what the rule is about.
 */
function looseRules(text: string, facts: EnforcerFacts): string[] {
  // A bullet and the indented lines after it.
  const bullets = underRules(text)
    .join("\n")
    .matchAll(/^[-*+] +(.+(?:\n[ \t]+\S.*)*)/gm);
  const named = (rule: string) =>
    tokensOf(rule).some(
      (token) => /^(?:gate|ci|hook):/.test(token) && enforcerExists(token, facts),
    );
  return Array.from(bullets, ([, rule = ""]) => rule.replace(/\s+/g, " ").trim()).filter(
    (rule) => !named(rule),
  );
}

/** What `planRuleTable` reads. */
export interface RuleTableInput {
  /** The file's name in the queue's sources, `AGENTS.md`. */
  readonly file: string;
  readonly text: string;
  /** The queue's text and its parsed lines, one entry per line. */
  readonly queue: { readonly text: string; readonly entries: readonly Correction[] };
  readonly facts: EnforcerFacts;
  /** `YYYY-MM-DD`: the date of a new queue entry. */
  readonly today: string;
}

/** The two texts as they should be, and what differs from what is there. */
export interface RuleTablePlan {
  readonly text: string;
  readonly queueText: string;
  readonly rules: number;
  /** The rules without an enforcer that exists, in the table and as bullets. */
  readonly marked: readonly string[];
  /** One line per difference; none when both files are current. */
  readonly stale: readonly string[];
}

/** The queue's changes: replaced lines by index, and new entries. */
interface QueueChange {
  readonly replaced: ReadonlyMap<number, Correction>;
  readonly added: readonly Correction[];
  readonly stale: readonly string[];
}

/**
 * One entry of the class `rule-without-enforcer` per marked rule, found by its source. The entry
 * of a rule that got its enforcer, or is gone, gets that as its `rule`; one whose rule lost the
 * enforcer again is opened again. An entry a person gave another class stays as it is.
 */
function queueChange(
  input: RuleTableInput,
  rows: readonly RuleRow[],
  marked: readonly string[],
): QueueChange {
  const { file, queue, today } = input;
  const sourceOf = (rule: string) => `${file}: ${rule}`;
  const open = new Set(marked.map(sourceOf));
  const enforced = new Map(
    rows.map((row) => [sourceOf(row.rule), tokensOf(row.enforcers).join(" ")]),
  );
  const replaced = new Map<number, Correction>();
  const stale: string[] = [];
  queue.entries.forEach((entry, index) => {
    const own = entry.class === RULE_WITHOUT_ENFORCER && entry.source.startsWith(sourceOf(""));
    if (!own || open.has(entry.source) === (entry.rule === null)) return;
    const rule = open.has(entry.source) ? null : (enforced.get(entry.source) ?? REMOVED);
    replaced.set(index, { ...entry, rule });
    stale.push(
      `the queue entry of "${entry.source}" is ${rule === null ? "closed, but the rule has no enforcer" : "open, but the rule has its enforcer or is gone"}`,
    );
  });
  const known = new Set(queue.entries.map(({ source }) => source));
  const added = [...open]
    .filter((source) => !known.has(source))
    .map((source) => ({
      date: today,
      class: RULE_WITHOUT_ENFORCER,
      source,
      note: QUEUE_NOTE,
      rule: null,
    }));
  stale.push(
    ...added.map(({ source }) => `a rule without an enforcer is not in the queue: "${source}"`),
  );
  return { replaced, added, stale };
}

/** The queue text with the lines of `change`; every other line keeps its bytes. */
function changedQueue(text: string, { replaced, added }: QueueChange): string {
  const all = linesOf(text);
  const seen = new Set(all.filter((_line, index) => !replaced.has(index)).map((l) => l.trim()));
  const lines = all.flatMap((line, index) => {
    const entry = replaced.get(index);
    if (entry === undefined) return [line];
    // Keys the format does not know stay; a line another one equals already would be a duplicate.
    const changed = JSON.stringify({ ...(JSON.parse(line) as object), rule: entry.rule });
    if (seen.has(changed)) return [];
    seen.add(changed);
    return [`${changed}\n`];
  });
  const kept = lines.join("");
  return kept + queueAppendix(kept, added);
}

/**
 * What the block of `input.text` and the queue should hold: the rows that are there, one row per
 * class with a rule, each marked when its enforcer does not exist, and one queue entry per marked
 * rule and per bullet under `## Rules` that names none. The text outside the block keeps its
 * bytes. Applied to its own result it changes nothing. Throws a `RuleTableError` for a file
 * without exactly one well-formed block.
 */
export function planRuleTable(input: RuleTableInput): RuleTablePlan {
  const { text, facts, queue } = input;
  const split = splitBlock(text);
  const present = parseRows(split);
  const rows = withClasses(present, queue.entries, facts);
  const block = renderRules(rows, facts);
  const cells = (lines: readonly string[]) =>
    lines.filter((line) => line.trim() !== "").map((line) => cellsOf(line).join("\0"));
  const wanted = cells(block).filter((_line, i) => i !== 1);
  const found = cells(split.block).filter((_line, i) => i !== 1);
  const current = wanted.join("\n") === found.join("\n");
  const differing = wanted
    .filter((line) => !found.includes(line))
    .map((line) => `the table lacks the row: ${line.replace("\0", " | ")}`);
  const outdated = differing.length > 0 ? differing : ["a row of the table is out of date"];
  const loose = looseRules(split.before + split.after, facts);
  const marked = [
    ...rows.filter((row) => !isReal(row.enforcers, facts)).map(({ rule }) => rule),
    ...loose,
  ];
  const change = queueChange(input, rows, marked);
  return {
    text: current
      ? text
      : `${split.before}${split.eol}${block.join(split.eol)}${split.eol}${split.eol}${split.after}`,
    queueText: changedQueue(queue.text, change),
    rules: rows.length,
    marked,
    stale: [...(current ? [] : outdated), ...change.stale],
  };
}
