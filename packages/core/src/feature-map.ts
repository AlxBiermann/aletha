import { z } from "zod";
import { openFence } from "./feature-map-fence.ts";
import type { FencedBlock } from "./feature-map-fence.ts";
import { parseScalar } from "./feature-map-scalar.ts";
import { statesOf } from "./state-map-block.ts";
import type { FeatureMapStates } from "./state-map-block.ts";

/** Frontmatter of a feature-map file under `.agents/skills/verify-<app>/features/`. */
const frontmatterSchema = z.object({
  covers: z.array(z.string().min(1)).min(1),
  last_verified: z.iso.date(),
  status: z.enum(["verified", "draft", "stale"]),
});

/** One problem in a feature-map file; `line` is 1-based. Keyed by frontmatter key or section. */
export type FeatureMapFinding =
  | { line: number; key: string; message: string }
  | { line: number; section: string; message: string };

/** The `covers` globs of a feature-map file, or the findings that keep them from being read. */
export type FeatureMapCovers =
  { ok: true; covers: string[] } | { ok: false; findings: FeatureMapFinding[] };

/** An H2 section a Markdown contract file must have: its name in findings, the titles it takes. */
export interface RequiredSection {
  label: string;
  matches: (title: string) => boolean;
}

/**
 * The shape of a Markdown file with frontmatter that a lint checks: the frontmatter schema, the
 * H2 sections it has exactly, in this order, none empty, and how findings name the file kind.
 */
export interface MarkdownContract<T> {
  frontmatter: z.ZodType<T>;
  sections: readonly RequiredSection[];
  /** Names the file kind in "unexpected section", for example "a feature map". */
  kind: string;
}

/** What `lintMarkdownContract` found, with the frontmatter as parsed for checks of the caller. */
export interface MarkdownLint {
  /** The frontmatter keys as parsed, before the schema; null when the block is missing. */
  fields: Readonly<Record<string, unknown>> | null;
  /** 1-based line of each frontmatter key. */
  keyLines: ReadonlyMap<string, number>;
  /** Sorted by line. */
  findings: FeatureMapFinding[];
  /** The fenced code blocks of the body, in order. */
  fences: readonly FencedBlock[];
}

/** A Markdown file's frontmatter as `readFrontmatter` parsed it, before any schema. */
export interface FrontmatterRead {
  /** The parsed keys; null when the block is missing or not closed. */
  fields: Readonly<Record<string, unknown>> | null;
  /** 1-based line of each key. */
  keyLines: ReadonlyMap<string, number>;
  /** The parser's findings (a missing or open block, unsupported lines, duplicate keys), by line. */
  findings: FeatureMapFinding[];
  /** 1-based line where the body starts: after the closing `---`, or 1 without a block. */
  bodyLine: number;
}

/** A section whose title is exactly `label`. */
export function exactSection(label: string): RequiredSection {
  return { label, matches: (title) => title === label };
}

/** The section of a feature map that may hold its state machine. */
const STATES_SECTION = "Sub-features";

/** The frontmatter and the four H2 sections every feature-map file has, in this order. */
const FEATURE_MAP: MarkdownContract<z.infer<typeof frontmatterSchema>> = {
  frontmatter: frontmatterSchema,
  sections: [
    exactSection(STATES_SECTION),
    exactSection("How to get to it (user POV)"),
    { label: "Driving it with …", matches: (t) => /^Driving it with \S/.test(t) },
    exactSection("Gotchas"),
  ],
  kind: "a feature map",
};

const FRONTMATTER_KEY = "frontmatter";
const H2 = /^## +(.*?)\s*$/;
const INLINE_CODE = /(`+)[^`]*?\1/g;
const PLACEHOLDER = /\b(?:TODO|TBD)\b|<(?!https?:\/\/)[A-Za-z][^<>`]*>/g;

interface Frontmatter {
  /** Parsed keys, or null when the block is missing or unterminated. */
  data: Record<string, unknown> | null;
  keyLines: Map<string, number>;
  itemLines: Map<string, number[]>;
  /** Index of the first body line. */
  bodyStart: number;
  findings: FeatureMapFinding[];
  /** Whether a `[…]` value is read as a flow list; otherwise it is a scalar, refused by `[`. */
  flowLists: boolean;
}

/** Where a scalar stands: its top-level key, the 1-based line for a finding, inside `[…]` or not. */
interface ScalarAt {
  key: string;
  line: number;
  inFlow?: boolean;
}

/**
 * The scalar `raw`; one `parseScalar` refuses is a finding at `at.line` (once per line and
 * message, as a flow list's items share their line), and its text is kept as written.
 */
function readScalar(fm: Frontmatter, at: ScalarAt, raw: string): string {
  const read = parseScalar(raw, at.inFlow ?? false);
  if ("value" in read) return read.value;
  const message = `\`${at.key}\`: ${read.error}`;
  if (!fm.findings.some((f) => f.line === at.line && f.message === message)) {
    fm.findings.push({ line: at.line, key: at.key, message });
  }
  return raw.trim();
}

const KEY_LINE = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/;
const ITEM_LINE = /^\s*- +(.*)$/;
const BLOCK_SCALAR = /^([>|])[+-]?$/;

function unsupported(index: number, line: string): FeatureMapFinding {
  return {
    line: index + 1,
    key: FRONTMATTER_KEY,
    message: `unsupported frontmatter line: ${line.trim()}`,
  };
}

function isSkipped(line: string): boolean {
  return line.trim() === "" || /^\s*#/.test(line);
}

/** A line below a key, with its 0-based index in the file. */
interface BlockLine {
  index: number;
  line: string;
}

/** The lines below a key that belong to it: indented, `- ` item, blank, or comment lines. */
function blockBelow(lines: readonly string[], start: number, close: number): BlockLine[] {
  const block: BlockLine[] = [];
  for (let index = start; index < close; index++) {
    const line = lines[index] ?? "";
    if (!/^(\s|- |#|$)/.test(line)) break;
    block.push({ index, line });
  }
  return block;
}

/**
 * The value of a key whose value is empty, from its block: a list of `- item` lines, or a map of
 * indented `key: value` lines, as the first content line decides; null without content. Other
 * lines are findings.
 */
function readBlock(fm: Frontmatter, key: string, block: readonly BlockLine[]): unknown {
  const content = block.filter(({ line }) => !isSkipped(line));
  if (content.length === 0) return null;
  if (!ITEM_LINE.test(content[0]?.line ?? "")) return readMap(fm, key, content);
  return readList(fm, key, content);
}

/** The `- item` lines of `key`'s block as a list; other lines are findings. */
function readList(fm: Frontmatter, key: string, content: readonly BlockLine[]): string[] {
  const list: string[] = [];
  for (const { index, line } of content) {
    const item = ITEM_LINE.exec(line)?.[1];
    if (item === undefined) {
      fm.findings.push(unsupported(index, line));
      continue;
    }
    list.push(readScalar(fm, { key, line: index + 1 }, item));
    fm.itemLines.get(key)?.push(index + 1);
  }
  return list;
}

/**
 * The indented `key: value` lines of a block as a map of scalars, all at the indent of the first;
 * other lines, deeper nesting among them, are findings.
 */
function readMap(
  fm: Frontmatter,
  key: string,
  content: readonly BlockLine[],
): Record<string, string> {
  // Whitespace only, so it is safe inside the pattern; a deeper or shallower line does not match.
  const indent = /^\s*/.exec(content[0]?.line ?? "")?.[0] ?? "";
  const keyLine = new RegExp(`^${indent}([A-Za-z_][\\w-]*):(?:\\s+(.*))?$`);
  const map: Record<string, string> = {};
  for (const { index, line } of content) {
    const entry = keyLine.exec(line);
    if (entry === null) fm.findings.push(unsupported(index, line));
    else map[entry[1] ?? ""] = readScalar(fm, { key, line: index + 1 }, entry[2] ?? "");
  }
  return map;
}

/**
 * A `>` (folded) or `|` (literal) block scalar from its indented lines; a line below it that is
 * neither indented, blank nor a comment is a finding.
 */
function readBlockScalar(fm: Frontmatter, style: string, block: readonly BlockLine[]): string {
  const text: string[] = [];
  for (const { index, line } of block) {
    if (/^(\s|$)/.test(line)) text.push(line.trim());
    else if (!isSkipped(line)) fm.findings.push(unsupported(index, line));
  }
  return style === ">" ? text.filter((line) => line !== "").join(" ") : text.join("\n").trim();
}

/** A `[a, b]` value on `key`'s line as a flow list, or null when it is none or flow lists are off. */
function readFlowList(fm: Frontmatter, key: string, value: string): string[] | null {
  if (!fm.flowLists || !value.startsWith("[") || !value.endsWith("]")) return null;
  const inner = value.slice(1, -1).trim();
  if (inner === "") return [];
  const line = fm.keyLines.get(key) ?? 1;
  return inner.split(",").map((item) => readScalar(fm, { key, line, inFlow: true }, item));
}

/**
 * Reads the value of `key`: `value` as written on its line, `block` the lines below it. A value
 * that is only a ` # comment` is empty, as in YAML: the block below is the key's.
 */
function readValue(
  fm: Frontmatter,
  key: string,
  value: string,
  block: readonly BlockLine[],
): unknown {
  const style = BLOCK_SCALAR.exec(value)?.[1];
  if (style !== undefined) return readBlockScalar(fm, style, block);
  if (value === "" || value.startsWith("#")) return readBlock(fm, key, block);
  for (const { index, line } of block) {
    if (!isSkipped(line)) fm.findings.push(unsupported(index, line));
  }
  return (
    readFlowList(fm, key, value) ?? readScalar(fm, { key, line: fm.keyLines.get(key) ?? 1 }, value)
  );
}

/** The index of the closing `---` line, or the finding that the frontmatter is missing or open. */
function frontmatterClose(lines: readonly string[]): number | FeatureMapFinding {
  if (lines[0]?.trimEnd() !== "---") {
    return {
      line: 1,
      key: FRONTMATTER_KEY,
      message: "missing frontmatter: the file must start with a `---` line",
    };
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (close !== -1) return close;
  return { line: 1, key: FRONTMATTER_KEY, message: "frontmatter is not closed by a `---` line" };
}

/**
 * Parses the frontmatter subset feature maps and skills use: scalars, block lists, flow lists
 * (unless `flowLists` is false), `>` and `|` block scalars, and one level of nested `key: value`
 * maps.
 */
function parseFrontmatter(lines: readonly string[], flowLists = true): Frontmatter {
  const result: Frontmatter = {
    data: null,
    keyLines: new Map(),
    itemLines: new Map(),
    bodyStart: 0,
    findings: [],
    flowLists,
  };
  const close = frontmatterClose(lines);
  if (typeof close !== "number") {
    result.findings.push(close);
    return result;
  }
  const data: Record<string, unknown> = {};
  for (let i = 1; i < close;) {
    const line = lines[i] ?? "";
    const entry = KEY_LINE.exec(line);
    if (entry === null) {
      if (!isSkipped(line)) result.findings.push(unsupported(i, line));
      i++;
      continue;
    }
    const key = entry[1] ?? "";
    if (key in data) {
      result.findings.push({ line: i + 1, key, message: `${key}: duplicate key` });
    }
    result.keyLines.set(key, i + 1);
    result.itemLines.set(key, []);
    const block = blockBelow(lines, i + 1, close);
    data[key] = readValue(result, key, (entry[2] ?? "").trim(), block);
    i += 1 + block.length;
  }
  result.data = data;
  result.bodyStart = close + 1;
  return result;
}

function validateFrontmatter<T>(
  fm: Frontmatter,
  schema: z.ZodType<T>,
): { data: T | null; findings: FeatureMapFinding[] } {
  if (fm.data === null) return { data: null, findings: [] };
  const parsed = schema.safeParse(fm.data);
  if (parsed.success) return { data: parsed.data, findings: [] };
  const findings = parsed.error.issues.map((issue) => {
    const [head, index] = issue.path;
    const key = typeof head === "string" ? head : FRONTMATTER_KEY;
    const keyLine = fm.keyLines.get(key) ?? 1;
    const line = typeof index === "number" ? (fm.itemLines.get(key)?.[index] ?? keyLine) : keyLine;
    const path = issue.path.length === 0 ? FRONTMATTER_KEY : issue.path.map(String).join(".");
    return { line, key, message: `${path}: ${issue.message}` };
  });
  return { data: null, findings };
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** How `readFrontmatter` reads: `flowLists: false` refuses `[a, b]` as Stage 0's skills check does. */
export interface FrontmatterOptions {
  flowLists?: boolean;
}

/**
 * Reads the frontmatter of a Markdown file with the parser every Markdown contract here uses (a
 * YAML subset), without a schema: what `map lint`, `verify lint` and `skills lint` all read.
 */
export function readFrontmatter(text: string, options: FrontmatterOptions = {}): FrontmatterRead {
  const fm = parseFrontmatter(splitLines(text), options.flowLists);
  return {
    fields: fm.data,
    keyLines: fm.keyLines,
    findings: fm.findings,
    bodyLine: fm.bodyStart + 1,
  };
}

const coversSchema = frontmatterSchema.pick({ covers: true });

/** Reads only the `covers` globs of a feature-map file; other keys and the body are not checked. */
export function readFeatureMapCovers(text: string): FeatureMapCovers {
  const fm = parseFrontmatter(splitLines(text));
  if (fm.data === null) return { ok: false, findings: fm.findings };
  const { data, findings } = validateFrontmatter(fm, coversSchema);
  return data === null ? { ok: false, findings } : { ok: true, covers: data.covers };
}

/** What a valid feature map says about itself, or the findings of `lintFeatureMap`. */
export type FeatureMapHead =
  | { ok: true; head: z.infer<typeof frontmatterSchema> }
  | { ok: false; findings: FeatureMapFinding[] };

/** The frontmatter of a feature-map file that `lintFeatureMap` accepts as a whole. */
export function readFeatureMapHead(text: string): FeatureMapHead {
  const findings = lintFeatureMap(text);
  if (findings.length > 0) return { ok: false, findings };
  return { ok: true, head: frontmatterSchema.parse(readFrontmatter(text).fields) };
}

interface Section {
  title: string;
  line: number;
  hasContent: boolean;
}

/**
 * Validates one feature-map file given its text, its `aletha-states` block included when it has
 * one; returns its findings sorted by line.
 */
export function lintFeatureMap(text: string): FeatureMapFinding[] {
  const { findings, fences } = lintMarkdownContract(text, FEATURE_MAP);
  const states = statesOf(fences, STATES_SECTION).findings;
  return [
    ...findings,
    ...states.map(({ line, message }) => ({ line, section: STATES_SECTION, message })),
  ].sort((a, b) => a.line - b.line);
}

/** Only the state machine of a feature-map file, with the findings `lintFeatureMap` has for it. */
export function readFeatureMapStates(text: string): FeatureMapStates {
  return statesOf(lintMarkdownContract(text, FEATURE_MAP).fences, STATES_SECTION);
}

/**
 * Lints a Markdown file with frontmatter against `contract`: the frontmatter subset parser and
 * schema, the required H2 sections (missing, unexpected, duplicate, out of order, empty), and
 * placeholders outside code (`TODO`, `TBD`, angle-bracket markers), each at its line.
 */
export function lintMarkdownContract<T>(text: string, contract: MarkdownContract<T>): MarkdownLint {
  const lines = splitLines(text);
  const fm = parseFrontmatter(lines);
  const findings = [...fm.findings, ...validateFrontmatter(fm, contract.frontmatter).findings];
  const { sections, fences } = scanSections(lines, fm.bodyStart, findings);
  findings.push(...checkSections(sections, lines.length, contract));
  findings.sort((a, b) => a.line - b.line);
  return { fields: fm.data, keyLines: fm.keyLines, findings, fences };
}

/** Fences hide placeholders throughout the file, but only the body can contain sections. */
function scanSections(
  lines: readonly string[],
  bodyStart: number,
  findings: FeatureMapFinding[],
): { sections: Section[]; fences: FencedBlock[] } {
  const sections: Section[] = [];
  const fences: FencedBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = openFence(lines, i);
    if (fence === null) {
      scanTextLine(lines[i] ?? "", i + 1, i < bodyStart ? null : sections, findings);
      continue;
    }
    const { info, close } = fence;
    if (i >= bodyStart) {
      markContent(sections);
      const section = sections.at(-1)?.title ?? null;
      const text = lines.slice(i + 1, close).join("\n");
      fences.push({ info, line: i + 1, section, text, closed: close < lines.length });
    }
    i = close;
  }
  return { sections, fences };
}

/** An unfenced line: check only placeholders in the frontmatter (`sections` is null). */
function scanTextLine(
  text: string,
  line: number,
  sections: Section[] | null,
  findings: FeatureMapFinding[],
): void {
  if (sections !== null) {
    const heading = H2.exec(text);
    if (heading) {
      sections.push({ title: heading[1] ?? "", line, hasContent: false });
      return;
    }
    if (text.trim() !== "") markContent(sections);
  }
  for (const match of text.replace(INLINE_CODE, "").matchAll(PLACEHOLDER)) {
    const message = `placeholder "${match[0]}"`;
    if (sections === null) findings.push({ line, key: FRONTMATTER_KEY, message });
    else {
      const section = sections.at(-1)?.title ?? "(before the first section)";
      findings.push({ line, section, message });
    }
  }
}

function markContent(sections: Section[]): void {
  const current = sections.at(-1);
  if (current) current.hasContent = true;
}

function checkSections<T>(
  sections: readonly Section[],
  lastLine: number,
  contract: MarkdownContract<T>,
): FeatureMapFinding[] {
  const required = contract.sections;
  const order = required.map((s) => `"## ${s.label}"`).join(", ");
  const findings: FeatureMapFinding[] = [];
  const matched: Section[][] = required.map(() => []);
  for (const section of sections) {
    const index = required.findIndex((r) => r.matches(section.title));
    if (index === -1) {
      findings.push({
        line: section.line,
        section: section.title,
        message: `unexpected section "## ${section.title}"; ${contract.kind} has exactly ${order}`,
      });
    } else {
      matched[index]?.push(section);
    }
    if (!section.hasContent) {
      findings.push({
        line: section.line,
        section: section.title,
        message: `empty section "## ${section.title}"`,
      });
    }
  }
  required.forEach((requiredSection, index) => {
    const found = matched[index] ?? [];
    for (const duplicate of found.slice(1)) {
      findings.push({
        line: duplicate.line,
        section: duplicate.title,
        message: `duplicate section "## ${duplicate.title}"`,
      });
    }
    if (found.length > 0) return;
    const next = matched.slice(index + 1).find((m) => m.length > 0)?.[0];
    findings.push({
      line: next?.line ?? Math.max(lastLine, 1),
      section: requiredSection.label,
      message: `missing section "## ${requiredSection.label}"`,
    });
  });
  const firsts = matched.flatMap((m) => m.slice(0, 1));
  firsts.forEach((section, i) => {
    const previous = firsts[i - 1];
    if (previous && section.line < previous.line) {
      findings.push({
        line: section.line,
        section: section.title,
        message: `section "## ${section.title}" is out of order; expected ${order}`,
      });
    }
  });
  return findings;
}
