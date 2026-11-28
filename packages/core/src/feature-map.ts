import { z } from "zod";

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

/** A feature-map file (repo-relative POSIX path) and the globs of the files it covers. */
export interface FeatureMapCoverage {
  file: string;
  covers: readonly string[];
}

/** A feature-map file whose covered `paths` changed while the file itself did not. */
export interface FeatureMapDrift {
  file: string;
  paths: string[];
}

/** Whether a repo-relative POSIX path matches a glob; injected so `core` needs no Node builtins. */
export type GlobMatcher = (path: string, glob: string) => boolean;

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

/** The frontmatter and the four H2 sections every feature-map file has, in this order. */
const FEATURE_MAP: MarkdownContract<z.infer<typeof frontmatterSchema>> = {
  frontmatter: frontmatterSchema,
  sections: [
    exactSection("Sub-features"),
    exactSection("How to get to it (user POV)"),
    { label: "Driving it with …", matches: (t) => /^Driving it with \S/.test(t) },
    exactSection("Gotchas"),
  ],
  kind: "a feature map",
};

const FRONTMATTER_KEY = "frontmatter";
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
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
}

// A whole quoted value, which whitespace and a `#` comment may follow (Stage 0's reader reads the
// same subset: `tools/gate/checks/skills.mjs`, pinned by `fixtures/skills/cases/`).
const SINGLE_QUOTED = /^'((?:[^']|'')*)'(?:\s+#.*)?$/;
const DOUBLE_QUOTED = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/;
const QUOTE_UNCLOSED = "a quoted value must end with its closing quote, or a ` # comment` after it";
const BAD_ESCAPE =
  "a double-quoted value may hold no control character and only the escapes JSON knows";

/**
 * A scalar as written: a plain value without its ` # comment`, a single-quoted value (`''` is a
 * quote) or a double-quoted value (the escapes JSON knows), either quoted one followed by nothing
 * or by a ` # comment`. Anything else that starts with a quote is `{ error }`.
 */
function parseScalar(raw: string): { value: string } | { error: string } {
  const value = raw.trim();
  if (value.startsWith("'")) {
    const single = SINGLE_QUOTED.exec(value)?.[1];
    return single === undefined
      ? { error: QUOTE_UNCLOSED }
      : { value: single.replaceAll("''", "'") };
  }
  if (!value.startsWith('"')) return { value: value.replace(/\s+#.*$/, "") };
  const double = DOUBLE_QUOTED.exec(value)?.[1];
  if (double === undefined) return { error: QUOTE_UNCLOSED };
  try {
    return { value: String(JSON.parse(`"${double}"`)) };
  } catch {
    return { error: BAD_ESCAPE };
  }
}

/** The scalar `raw` of `key`; one `parseScalar` refuses is a finding at `line`, kept as written. */
function readScalar(fm: Frontmatter, key: string, line: number, raw: string): string {
  const read = parseScalar(raw);
  if ("value" in read) return read.value;
  fm.findings.push({ line, key, message: `\`${key}\`: ${read.error}` });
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
    list.push(readScalar(fm, key, index + 1, item));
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
    else map[entry[1] ?? ""] = readScalar(fm, key, index + 1, entry[2] ?? "");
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

/** Reads the value of `key`: `value` as written on its line, `block` the lines below it. */
function readValue(
  fm: Frontmatter,
  key: string,
  value: string,
  block: readonly BlockLine[],
): unknown {
  const style = BLOCK_SCALAR.exec(value)?.[1];
  if (style !== undefined) return readBlockScalar(fm, style, block);
  if (value === "") return readBlock(fm, key, block);
  for (const { index, line } of block) {
    if (!isSkipped(line)) fm.findings.push(unsupported(index, line));
  }
  const line = fm.keyLines.get(key) ?? 1;
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner === "" ? [] : inner.split(",").map((item) => readScalar(fm, key, line, item));
  }
  return readScalar(fm, key, line, value);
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
 * Parses the frontmatter subset feature maps and skills use: scalars, block lists, flow lists,
 * `>` and `|` block scalars, and one level of nested `key: value` maps.
 */
function parseFrontmatter(lines: readonly string[]): Frontmatter {
  const result: Frontmatter = {
    data: null,
    keyLines: new Map(),
    itemLines: new Map(),
    bodyStart: 0,
    findings: [],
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

/**
 * Reads the frontmatter of a Markdown file with the parser every Markdown contract here uses (a
 * YAML subset), without a schema: what `map lint`, `verify lint` and `skills lint` all read.
 */
export function readFrontmatter(text: string): FrontmatterRead {
  const fm = parseFrontmatter(splitLines(text));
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

/**
 * Feature-map files that drifted: a changed path matches one of their `covers` globs, but the map
 * file itself is not among the changed paths. Keeps the order of `maps` and of `changed`.
 */
export function findFeatureMapDrift(
  maps: readonly FeatureMapCoverage[],
  changed: readonly string[],
  matches: GlobMatcher,
): FeatureMapDrift[] {
  const changedSet = new Set(changed);
  return maps.flatMap((map) => {
    if (changedSet.has(map.file)) return [];
    const paths = changed.filter((path) => map.covers.some((glob) => matches(path, glob)));
    return paths.length > 0 ? [{ file: map.file, paths }] : [];
  });
}

interface Section {
  title: string;
  line: number;
  hasContent: boolean;
}

/** Validates one feature-map file given its text; returns its findings sorted by line. */
export function lintFeatureMap(text: string): FeatureMapFinding[] {
  return lintMarkdownContract(text, FEATURE_MAP).findings;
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

  const sections: Section[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fenceMark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // A fence closes with the same character, at least as long as the opening one.
      if (fenceMark?.startsWith(fence)) fence = null;
      continue;
    }
    if (fenceMark !== undefined) {
      fence = fenceMark;
      if (i >= fm.bodyStart) markContent(sections);
      continue;
    }
    const inBody = i >= fm.bodyStart;
    const heading = inBody ? H2.exec(line) : null;
    if (heading) {
      sections.push({ title: heading[1] ?? "", line: i + 1, hasContent: false });
      continue;
    }
    if (inBody && line.trim() !== "") markContent(sections);
    findings.push(...placeholders(line, i + 1, inBody ? sections : null));
  }

  findings.push(...checkSections(sections, lines.length, contract));
  return {
    fields: fm.data,
    keyLines: fm.keyLines,
    findings: findings.sort((a, b) => a.line - b.line),
  };
}

/** Placeholders in one line outside inline code; `sections` is null in the frontmatter. */
function placeholders(
  line: string,
  lineNumber: number,
  sections: readonly Section[] | null,
): FeatureMapFinding[] {
  return [...line.replace(INLINE_CODE, "").matchAll(PLACEHOLDER)].map((match) => {
    const message = `placeholder "${match[0]}"`;
    return sections === null
      ? { line: lineNumber, key: FRONTMATTER_KEY, message }
      : {
          line: lineNumber,
          section: sections.at(-1)?.title ?? "(before the first section)",
          message,
        };
  });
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
