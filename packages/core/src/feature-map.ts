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

interface RequiredSection {
  label: string;
  matches: (title: string) => boolean;
}

/** The four H2 sections every feature-map file has, in this order. */
const REQUIRED_SECTIONS: readonly RequiredSection[] = [
  { label: "Sub-features", matches: (t) => t === "Sub-features" },
  { label: "How to get to it (user POV)", matches: (t) => t === "How to get to it (user POV)" },
  { label: "Driving it with …", matches: (t) => /^Driving it with \S/.test(t) },
  { label: "Gotchas", matches: (t) => t === "Gotchas" },
];

const SECTION_ORDER = REQUIRED_SECTIONS.map((s) => `"## ${s.label}"`).join(", ");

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

function parseScalar(raw: string): string {
  const value = raw.trim();
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  return value.replace(/\s+#.*$/, "");
}

/** Parses the frontmatter subset feature maps use: scalars, block lists, and flow lists. */
function parseFrontmatter(lines: readonly string[]): Frontmatter {
  const result: Frontmatter = {
    data: null,
    keyLines: new Map(),
    itemLines: new Map(),
    bodyStart: 0,
    findings: [],
  };
  if (lines[0]?.trimEnd() !== "---") {
    result.findings.push({
      line: 1,
      key: FRONTMATTER_KEY,
      message: "missing frontmatter: the file must start with a `---` line",
    });
    return result;
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (close === -1) {
    result.findings.push({
      line: 1,
      key: FRONTMATTER_KEY,
      message: "frontmatter is not closed by a `---` line",
    });
    return result;
  }
  const data: Record<string, unknown> = {};
  let listKey: string | null = null;
  for (let i = 1; i < close; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const item = /^\s*- +(.*)$/.exec(line);
    if (item && listKey !== null) {
      const list = Array.isArray(data[listKey]) ? (data[listKey] as unknown[]) : [];
      list.push(parseScalar(item[1] ?? ""));
      data[listKey] = list;
      result.itemLines.get(listKey)?.push(i + 1);
      continue;
    }
    const entry = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!entry) {
      result.findings.push({
        line: i + 1,
        key: FRONTMATTER_KEY,
        message: `unsupported frontmatter line: ${line.trim()}`,
      });
      listKey = null;
      continue;
    }
    const key = entry[1] ?? "";
    const value = (entry[2] ?? "").trim();
    if (key in data) {
      result.findings.push({ line: i + 1, key, message: `${key}: duplicate key` });
    }
    result.keyLines.set(key, i + 1);
    result.itemLines.set(key, []);
    listKey = null;
    if (value === "") {
      data[key] = null;
      listKey = key;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      data[key] = inner === "" ? [] : inner.split(",").map(parseScalar);
    } else {
      data[key] = parseScalar(value);
    }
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
  const lines = splitLines(text);
  const fm = parseFrontmatter(lines);
  const findings = [...fm.findings, ...validateFrontmatter(fm, frontmatterSchema).findings];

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
    const current = sections.at(-1);
    for (const match of line.replace(INLINE_CODE, "").matchAll(PLACEHOLDER)) {
      const message = `placeholder "${match[0]}"`;
      findings.push(
        !inBody
          ? { line: i + 1, key: FRONTMATTER_KEY, message }
          : { line: i + 1, section: current?.title ?? "(before the first section)", message },
      );
    }
  }

  findings.push(...checkSections(sections, lines.length));
  return findings.sort((a, b) => a.line - b.line);
}

function markContent(sections: Section[]): void {
  const current = sections.at(-1);
  if (current) current.hasContent = true;
}

function checkSections(sections: readonly Section[], lastLine: number): FeatureMapFinding[] {
  const findings: FeatureMapFinding[] = [];
  const matched: Section[][] = REQUIRED_SECTIONS.map(() => []);
  for (const section of sections) {
    const index = REQUIRED_SECTIONS.findIndex((r) => r.matches(section.title));
    if (index === -1) {
      findings.push({
        line: section.line,
        section: section.title,
        message: `unexpected section "## ${section.title}"; a feature map has exactly ${SECTION_ORDER}`,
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
  REQUIRED_SECTIONS.forEach((required, index) => {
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
      section: required.label,
      message: `missing section "## ${required.label}"`,
    });
  });
  const firsts = matched.flatMap((m) => m.slice(0, 1));
  firsts.forEach((section, i) => {
    const previous = firsts[i - 1];
    if (previous && section.line < previous.line) {
      findings.push({
        line: section.line,
        section: section.title,
        message: `section "## ${section.title}" is out of order; expected ${SECTION_ORDER}`,
      });
    }
  });
  return findings;
}
