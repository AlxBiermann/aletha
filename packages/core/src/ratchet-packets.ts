// G-3: `.aletha/baseline.json` cut into work packets for agents (docs/architecture/ratchet.md,
// "Work packets"). Pure: the caller reads the baseline, lists the repository's files, ranks them
// by its hotspots and hands in sha256.
import type { ViolationCounts } from "./baseline.ts";

/** How much one packet may hold. A file over `maxViolations` is a packet of its own. */
export interface PacketLimits {
  readonly maxViolations: number;
  readonly maxFiles: number;
}

export const PACKET_LIMITS: PacketLimits = { maxViolations: 10, maxFiles: 5 };

/** One rule of a packet: its violations over the packet's files, and its fix where one is known. */
interface PacketRule {
  readonly rule: string;
  readonly count: number;
  readonly fix: string | null;
}

/** Files of one folder an agent brings to zero in one change. */
export interface WorkPacket {
  /** `packet-` and 10 hex digits of the sha256 of the file paths: the same while they are. */
  readonly id: string;
  /** Repo-relative, sorted; all in one folder. */
  readonly files: readonly string[];
  readonly violations: number;
  /** Most violations first, then by rule id. */
  readonly rules: readonly PacketRule[];
  /** The files' tests by name (`testsOf`), sorted. */
  readonly tests: readonly string[];
  /** The changes of the hotspot window that touched its busiest file; null: not measured. */
  readonly changes: number | null;
}

export interface PacketInput {
  readonly counts: ViolationCounts;
  readonly limits: PacketLimits;
  /** sha256 of `text` (UTF-8) as lowercase hex; injected so `core` needs no builtins. */
  readonly sha256: (text: string) => string;
  /** The changes per file of the hotspot window; null when no history could be read. */
  readonly changes: ReadonlyMap<string, number> | null;
  /** The repository's files, in which the packets' tests are looked up. */
  readonly repoFiles: readonly string[];
  /** The fix text per rule id of the baseline, for the rules the caller knows. */
  readonly fixes: ReadonlyMap<string, string>;
}

/** A file of the baseline with its sum of violations and the sha256 of its path. */
interface Entry {
  readonly file: string;
  readonly violations: number;
  readonly hash: string;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const folderOf = (file: string): string => file.slice(0, file.lastIndexOf("/") + 1);
const sumOf = (entries: readonly Entry[]): number =>
  entries.reduce((sum, { violations }) => sum + violations, 0);

/** Bit `depth` of the hex number `hash`, from its left. */
const bitOf = (hash: string, depth: number): number =>
  (Number.parseInt(hash.charAt(depth >> 2), 16) >> (3 - (depth & 3))) & 1;

/**
 * The entries of one folder as one group while it fits, else halved by the next bit of each path's
 * hash. Which half a file is in depends on its own path alone, so a file that leaves the baseline
 * changes no group but its own, except that two halves that fit together become one again.
 */
function groups(entries: readonly Entry[], limits: PacketLimits, depth = 0): Entry[][] {
  if (entries.length === 0) return [];
  const fits = entries.length <= limits.maxFiles && sumOf(entries) <= limits.maxViolations;
  if (fits || entries.length === 1) return [[...entries]];
  return [0, 1].flatMap((half) =>
    groups(
      entries.filter(({ hash }) => bitOf(hash, depth) === half),
      limits,
      depth + 1,
    ),
  );
}

/** `name` without its last extension, and the extension; every JavaScript and TypeScript one is `js`. */
function nameParts(name: string): readonly [stem: string, extension: string] {
  const dot = name.lastIndexOf(".");
  if (dot < 1) return [name, ""];
  const extension = name.slice(dot + 1);
  return [name.slice(0, dot), /^[cm]?[jt]sx?$/.test(extension) ? "js" : extension];
}

/** What a test's stem names: `a.test`, `a_spec`, `test_a`, `ATest`, `ATests` and `AIT` name `a`. */
const TEST_STEM = /^(?:(.+)[._-](?:test|spec)|test_(.+)|(.+?)(?:Tests?|IT))$/;
const TEST_FOLDER = /(?:^|\/)(?:tests?|specs?|__tests__)\//;

/** Whether `file` is a test by its name. */
export const isTestFile = (file: string): boolean =>
  TEST_STEM.test(nameParts(file.slice(folderOf(file).length))[0]);

/** The test files among `repoFiles` by the stem and extension of the file each names. */
function testIndex(repoFiles: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const index = new Map<string, string[]>();
  for (const path of repoFiles) {
    const [stem, extension] = nameParts(path.slice(folderOf(path).length));
    const [, dotted, prefixed, suffixed] = TEST_STEM.exec(stem) ?? [];
    const tested = dotted ?? prefixed ?? suffixed;
    if (tested === undefined) continue;
    const key = `${tested}.${extension}`;
    index.set(key, [...(index.get(key) ?? []), path]);
  }
  return index;
}

/**
 * The tests of `file` by name: those in its folder or below it; without one, those in any folder
 * named `test`, `tests`, `spec`, `specs` or `__tests__`.
 */
function testsOf(file: string, index: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const folder = folderOf(file);
  const named = index.get(nameParts(file.slice(folder.length)).join(".")) ?? [];
  const near = named.filter((path) =>
    folder === "" ? !path.includes("/") : path.startsWith(folder),
  );
  return near.length > 0 ? near : named.filter((path) => TEST_FOLDER.test(path));
}

function rulesOf(files: readonly string[], { counts, fixes }: PacketInput): PacketRule[] {
  const totals = new Map<string, number>();
  for (const file of files) {
    for (const [rule, count] of counts.get(file) ?? []) {
      totals.set(rule, (totals.get(rule) ?? 0) + count);
    }
  }
  return [...totals]
    .map(([rule, count]) => ({ rule, count, fix: fixes.get(rule) ?? null }))
    .sort((a, b) => b.count - a.count || byText(a.rule, b.rule));
}

function packet(
  entries: readonly Entry[],
  input: PacketInput,
  index: ReadonlyMap<string, readonly string[]>,
): WorkPacket {
  const files = entries.map(({ file }) => file).sort(byText);
  const { sha256, changes } = input;
  return {
    id: `packet-${sha256(files.join("\n")).slice(0, 10)}`,
    files,
    violations: sumOf(entries),
    rules: rulesOf(files, input),
    tests: [...new Set(files.flatMap((file) => testsOf(file, index)))].sort(byText),
    changes: changes === null ? null : Math.max(...files.map((file) => changes.get(file) ?? 0)),
  };
}

/**
 * The baseline's files as disjoint packets, each file in exactly one: files of one folder, within
 * both limits, a file over `maxViolations` alone. The most changed first, then the most
 * violations, then by path. Equal counts and limits give equal packets and ids.
 */
export function workPackets(input: PacketInput): WorkPacket[] {
  const folders = new Map<string, Entry[]>();
  for (const [file, rules] of input.counts) {
    const violations = [...rules.values()].reduce((sum, count) => sum + count, 0);
    const entries = folders.get(folderOf(file)) ?? [];
    entries.push({ file, violations, hash: input.sha256(file) });
    folders.set(folderOf(file), entries);
  }
  const { limits } = input;
  const index = testIndex(input.repoFiles);
  const over = ({ violations }: Entry) => violations > limits.maxViolations;
  return [...folders.values()]
    .flatMap((entries) => [
      ...entries.filter(over).map((entry) => [entry]),
      ...groups(
        entries.filter((entry) => !over(entry)),
        limits,
      ),
    ])
    .map((entries) => packet(entries, input, index))
    .sort(
      (a, b) =>
        (b.changes ?? 0) - (a.changes ?? 0) ||
        b.violations - a.violations ||
        byText(a.files[0] ?? "", b.files[0] ?? ""),
    );
}
