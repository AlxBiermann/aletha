import { RatchetInputError, parseBaseline } from "@trellis/core";
import type { KnownCounts } from "@trellis/core";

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

/**
 * Parses baseline JSON `text` into its counts and cleared rules; a refusal starts with `header` and
 * names each key path.
 */
export function parseBaselineText(text: string, header: string): KnownCounts {
  try {
    const { counts, cleared } = parseBaseline(JSON.parse(text) as unknown);
    return { counts, cleared };
  } catch (error) {
    const issues = error instanceof RatchetInputError ? error.issues : [errorText(error)];
    throw new RatchetFailure([header, ...issues.map((line) => `  ${line}`)]);
  }
}

/**
 * The line after a refusal that names `rules`, which `whose` baseline does not know, and `how` they
 * could enter it; no line without such rules. Admitting is the one way a count may rise, so the
 * line says that it is the owner's call.
 */
export function newRuleNote(rules: readonly string[], whose: string, how: string): string[] {
  if (rules.length === 0) return [];
  return [
    `new rule(s) unknown to ${whose}: ${rules.join(", ")}; a rule just turned on ${how}, in a change the owner merges`,
  ];
}
