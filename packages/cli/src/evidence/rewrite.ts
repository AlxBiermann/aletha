import { stripVTControlCharacters } from "node:util";
import type { EvidenceRun } from "@trellis/core";

// When `trellis evidence rerun` rewrites a stored run: the rule of Stage 0's `rewriteReason`
// (`tools/evidence.mjs`, #263) with the product's single key. Stage 0 also accepts the content key
// of #155 and rewrites a run holding it with `recorded with the other key`; the product computes
// no content key, so such a run is one whose `changeHash` is not the change key now.
// `rewrite.test.ts` pins both rules to each other, `rerun-cases.test.ts` both `rerun`s.

/** What the rule judges: a stored run, its transcript, and the proof's result and key now. */
export interface RewriteInput {
  readonly stored: Pick<EvidenceRun, "changeHash" | "exitCode" | "expectOutput">;
  /** The stored run's transcript as written. */
  readonly storedTranscript: string;
  /** Exit code and output of the proof command just now. */
  readonly exitCode: number;
  readonly output: string;
  /** The branch's change key now (`branchChangeKey`). */
  readonly current: string;
  /** `rerun --refresh`: rewrite every run. */
  readonly refresh: boolean;
}

/** The `--expect-output` verdict of `output`: "none" without a regex, else whether it matches. */
function outputVerdict(pattern: string | undefined, output: string): string {
  if (pattern === undefined) return "none";
  return new RegExp(pattern, "m").test(stripVTControlCharacters(output)) ? "match" : "no match";
}

/**
 * Why `rerun` rewrites a stored run (its transcript, `exitCode`, `sourceHash` and `changeHash`), or
 * null to keep it byte-identical: unchanged when its `changeHash` is the change key now, the exit
 * code is the stored one, and the `--expect-output` verdict of the fresh output is that of the
 * stored transcript. A line that changes on every run (a duration, a temp path) or a merge of
 * `main` that leaves the branch's hunks alone therefore rewrites nothing. Accepted limit, as in
 * Stage 0: a run without `--expect-output` whose output changed while its key and exit code did
 * not keeps its earlier transcript; its content was never asserted. Pure.
 */
export function rewriteReason(input: RewriteInput): string | null {
  const { stored, exitCode } = input;
  if (input.refresh) return "--refresh";
  if (stored.changeHash === undefined) return "no changeHash";
  if (stored.changeHash !== input.current) return "the branch's change differs";
  if (exitCode !== stored.exitCode) {
    return `exit code ${String(stored.exitCode)} → ${String(exitCode)}`;
  }
  const before = outputVerdict(stored.expectOutput, input.storedTranscript);
  const after = outputVerdict(stored.expectOutput, input.output);
  if (before === after) return null;
  const regex = `/${stored.expectOutput ?? ""}/`;
  return after === "match" ? `output matches ${regex} now` : `output no longer matches ${regex}`;
}
