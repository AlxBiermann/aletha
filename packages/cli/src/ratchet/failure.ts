import { RatchetInputError, parseBaseline } from "@trellis/core";
import type { ViolationCounts } from "@trellis/core";

/** A refusal: its lines go to stderr and the command exits 1. */
export class RatchetFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parses baseline JSON `text`; a refusal starts with `header` and names each key path. */
export function parseBaselineText(text: string, header: string): ViolationCounts {
  try {
    return parseBaseline(JSON.parse(text) as unknown).counts;
  } catch (error) {
    const issues = error instanceof RatchetInputError ? error.issues : [errorText(error)];
    throw new RatchetFailure([header, ...issues.map((line) => `  ${line}`)]);
  }
}
