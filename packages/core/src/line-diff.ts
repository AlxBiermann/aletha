// The difference of two texts as a unified diff (#741), so `aletha update` (#581) can show how a
// locally changed file differs from the new template. Lines are compared whole, each with its `\n`,
// so a last line without one differs from the same line with one, as in `diff -u`.
//
// The edits come from Myers' difference algorithm in its linear-space form (the middle snake, split
// as diff-match-patch bisects): after the lines both texts share at their start and end are cut off,
// N and M lines with D lines removed or added take O((N + M) · D) time and O(N + M) space. The search
// stops after `MAX_STEPS` edits from each end: a part of the texts whose shortest edit script
// removes and adds more than 2 · `MAX_STEPS` lines is shown removed whole and added whole, still a
// correct diff, so time stays O((N + M) · min(D, 2 · MAX_STEPS)) for two large unrelated texts.

import { onOneLine } from "./init-detect.ts";

/** What `lineDiff` names the two texts in its `---` and `+++` lines. */
export interface LineDiffNames {
  readonly from: string;
  readonly to: string;
}

/** Lines of context around each change, as `diff -u` shows them. */
const CONTEXT = 3;
const NO_NEWLINE = "\\ No newline at end of file";
/** How many edits the search goes from each end of a part before it shows the part replaced whole. */
const MAX_STEPS = 1000;

/** Both texts as line ids (equal lines, equal ids) and which lines the diff removes and adds. */
interface Sides {
  readonly a: Int32Array;
  readonly b: Int32Array;
  readonly removed: Uint8Array;
  readonly added: Uint8Array;
}

/** A part of both texts still to compare: lines `aLo` up to `aHi` (exclusive) of a, likewise b. */
interface Box {
  readonly aLo: number;
  readonly aHi: number;
  readonly bLo: number;
  readonly bHi: number;
}

/** One middle-snake search over a box of `n` by `m` lines. */
interface Search {
  readonly sides: Sides;
  readonly box: Box;
  readonly n: number;
  readonly m: number;
  readonly delta: number;
  /** Where diagonal 0 sits in the vectors. */
  readonly offset: number;
}

/** One direction of the search: the furthest x reached per diagonal (-1: not reached). */
interface Walk {
  readonly v: Int32Array;
  readonly other: Int32Array;
  readonly forward: boolean;
  /** Whether this direction looks for the other's path: forward for an odd delta, else backward. */
  readonly checks: boolean;
  /** Diagonals left out at each end: their paths left the box. */
  start: number;
  end: number;
}

type Point = readonly [number, number];

/** One line of the edit script: kept, removed or added, with its `\n` when it has one. */
interface Entry {
  readonly mark: " " | "-" | "+";
  readonly line: string;
}

/** `text` as its lines, each with its `\n`; the last one lacks it when `text` does not end in one. */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Both texts' lines as ids, equal lines with equal ids, so comparing a line is comparing a number. */
function idsOf(before: readonly string[], after: readonly string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    const known = ids.get(line);
    if (known !== undefined) return known;
    ids.set(line, ids.size);
    return ids.size - 1;
  };
  return [Int32Array.from(before, idOf), Int32Array.from(after, idOf)];
}

/** `box` without the lines both texts share at its start and at its end. */
function trimmed({ a, b }: Sides, box: Box): Box {
  let { aLo, aHi, bLo, bHi } = box;
  while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
    aLo += 1;
    bLo += 1;
  }
  while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) {
    aHi -= 1;
    bHi -= 1;
  }
  return { aLo, aHi, bLo, bHi };
}

/** Whether line `x` of a equals line `y` of b, counted from the box's start or, backward, its end. */
function same({ sides, box }: Search, forward: boolean, x: number, y: number): boolean {
  return forward
    ? sides.a[box.aLo + x] === sides.b[box.bLo + y]
    : sides.a[box.aHi - 1 - x] === sides.b[box.bHi - 1 - y];
}

/** The furthest x the walk reaches on diagonal `k` with `d` edits, following equal lines. */
function furthest(search: Search, walk: Walk, k: number, d: number): number {
  const below = walk.v[search.offset + k - 1] ?? -1;
  const above = walk.v[search.offset + k + 1] ?? -1;
  let x = k === -d || (k !== d && below < above) ? above : below + 1;
  let y = x - k;
  while (x < search.n && y < search.m && same(search, walk.forward, x, y)) {
    x += 1;
    y += 1;
  }
  return x;
}

/** Where the walk on diagonal `k` overlaps the other direction's path, as a split point, if it does. */
function meeting(search: Search, walk: Walk, k: number): Point | undefined {
  const across = walk.other[search.offset + search.delta - k] ?? -1;
  if (across === -1) return undefined;
  const reached = walk.v[search.offset + k] ?? -1;
  const [x, diagonal, back] = walk.forward
    ? [reached, k, across]
    : [across, search.delta - k, reached];
  if (x < search.n - back) return undefined;
  return [search.box.aLo + x, search.box.bLo + x - diagonal];
}

/** Advances the walk to `d` edits on each diagonal; the split point once it meets the other walk. */
function step(search: Search, walk: Walk, d: number): Point | undefined {
  for (let k = -d + walk.start; k <= d - walk.end; k += 2) {
    const x = furthest(search, walk, k, d);
    walk.v[search.offset + k] = x;
    if (x > search.n) walk.end += 2;
    else if (x - k > search.m) walk.start += 2;
    else if (walk.checks) {
      const split = meeting(search, walk, k);
      if (split !== undefined) return split;
    }
  }
  return undefined;
}

/** A vector for `max` edits: every diagonal unreached but diagonal 1, where each walk starts. */
function vector(max: number): Int32Array {
  const v = new Int32Array(2 * max + 3).fill(-1);
  v[max + 2] = 0;
  return v;
}

/**
 * A point on a shortest edit path through `box`, between its start and its end; undefined when that
 * path removes and adds more than 2 · `MAX_STEPS` lines.
 */
function middle(sides: Sides, box: Box): Point | undefined {
  const n = box.aHi - box.aLo;
  const m = box.bHi - box.bLo;
  const max = Math.min(Math.ceil((n + m) / 2), MAX_STEPS);
  const search: Search = { sides, box, n, m, delta: n - m, offset: max + 1 };
  const odd = (n - m) % 2 !== 0;
  const forward = vector(max);
  const backward = vector(max);
  const walks: Walk[] = [
    { v: forward, other: backward, forward: true, checks: odd, start: 0, end: 0 },
    { v: backward, other: forward, forward: false, checks: !odd, start: 0, end: 0 },
  ];
  for (let d = 0; d <= max; d += 1) {
    for (const walk of walks) {
      const split = step(search, walk, d);
      if (split !== undefined) return split;
    }
  }
  return undefined;
}

/** Marks the lines of `whole` a shortest edit script removes and adds, or all when it is too long. */
function compare(sides: Sides, whole: Box): void {
  const box = trimmed(sides, whole);
  const split = box.aLo === box.aHi || box.bLo === box.bHi ? undefined : middle(sides, box);
  if (split === undefined) {
    sides.removed.fill(1, box.aLo, box.aHi);
    sides.added.fill(1, box.bLo, box.bHi);
    return;
  }
  const [x, y] = split;
  compare(sides, { aLo: box.aLo, aHi: x, bLo: box.bLo, bHi: y });
  compare(sides, { aLo: x, aHi: box.aHi, bLo: y, bHi: box.bHi });
}

/** The edit script in order: at each change its removed lines, then its added lines. */
function scriptOf(sides: Sides, before: readonly string[], after: readonly string[]): Entry[] {
  const script: Entry[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (sides.removed[i] === 1) {
      script.push({ mark: "-", line: before[i] ?? "" });
      i += 1;
    } else if (sides.added[j] === 1) {
      script.push({ mark: "+", line: after[j] ?? "" });
      j += 1;
    } else {
      script.push({ mark: " ", line: before[i] ?? "" });
      i += 1;
      j += 1;
    }
  }
  return script;
}

/** The hunks as script ranges [start, end): each change with its context, overlapping ones joined. */
function hunkRanges(script: readonly Entry[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const [index, { mark }] of script.entries()) {
    if (mark === " ") continue;
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(script.length, index + CONTEXT + 1);
    const last = ranges.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = end;
    else ranges.push([start, end]);
  }
  return ranges;
}

/** A hunk header's range as `diff -u` writes it: no count for one line, the line before for none. */
function rangeText(first: number, count: number): string {
  if (count === 1) return String(first);
  return `${String(count === 0 ? first - 1 : first)},${String(count)}`;
}

/** An entry as printed lines, unprintable characters escaped, then git's marker if it has no `\n`. */
function entryLines({ mark, line }: Entry): string[] {
  if (!line.endsWith("\n")) return [onOneLine(mark + line), NO_NEWLINE];
  return [onOneLine(mark + line.slice(0, -1))];
}

/** The hunks' printed lines; `range` positions count the lines of each text before it. */
function hunksText(script: readonly Entry[]): string[] {
  const lines: string[] = [];
  let index = 0;
  let before = 0;
  let after = 0;
  for (const [start, end] of hunkRanges(script)) {
    for (; index < start; index += 1) {
      before += Number(script[index]?.mark !== "+");
      after += Number(script[index]?.mark !== "-");
    }
    const entries = script.slice(start, end);
    const removed = entries.filter(({ mark }) => mark !== "+").length;
    const added = entries.filter(({ mark }) => mark !== "-").length;
    lines.push(`@@ -${rangeText(before + 1, removed)} +${rangeText(after + 1, added)} @@`);
    for (const entry of entries) lines.push(...entryLines(entry));
  }
  return lines;
}

/**
 * The unified diff from `before` to `after`, `""` when they are equal: `--- from`, `+++ to`, then
 * hunks with up to three lines of context, numbered as `diff -u` numbers them. A text without a
 * final newline gets git's `\ No newline at end of file` after its last line. Every line goes
 * through `onOneLine`, so no control or format character of either text reaches a terminal.
 */
export function lineDiff(before: string, after: string, names: LineDiffNames): string {
  if (before === after) return "";
  const beforeLines = linesOf(before);
  const afterLines = linesOf(after);
  const [a, b] = idsOf(beforeLines, afterLines);
  const sides: Sides = {
    a,
    b,
    removed: new Uint8Array(a.length),
    added: new Uint8Array(b.length),
  };
  compare(sides, { aLo: 0, aHi: a.length, bLo: 0, bHi: b.length });
  const script = scriptOf(sides, beforeLines, afterLines);
  const header = [`--- ${onOneLine(names.from)}`, `+++ ${onOneLine(names.to)}`];
  return `${[...header, ...hunksText(script)].join("\n")}\n`;
}
