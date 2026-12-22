/** Fenced code blocks of the Markdown files `feature-map.ts` reads. */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*(\S*)/;

/** A fenced code block of a Markdown body. */
export interface FencedBlock {
  /** The first word after the opening fence, `""` when there is none. */
  readonly info: string;
  /** 1-based line of the opening fence. */
  readonly line: number;
  /** The title of the H2 section it stands in; null before the first one. */
  readonly section: string | null;
  /** The lines between the fences. */
  readonly text: string;
  /** Whether a closing fence ends it; otherwise it runs to the end of the file. */
  readonly closed: boolean;
}

/** Where a fence that opens at a line ends: its first word and the index of its closing line. */
export interface OpenFence {
  readonly info: string;
  /** The line count when nothing closes it. */
  readonly close: number;
}

/** The fence that line `index` opens, or null when it opens none. */
export function openFence(lines: readonly string[], index: number): OpenFence | null {
  const [, mark, info = ""] = FENCE.exec(lines[index] ?? "") ?? [];
  if (mark === undefined) return null;
  // A fence closes with the same character, at least as long as the opening one.
  const close = lines.findIndex((line, i) => i > index && FENCE.exec(line)?.[1]?.startsWith(mark));
  return { info, close: close === -1 ? lines.length : close };
}
