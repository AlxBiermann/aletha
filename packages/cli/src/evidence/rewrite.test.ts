import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { rewriteReason } from "./rewrite.ts";
import type { RewriteInput } from "./rewrite.ts";

// The product's rule against Stage 0's `rewriteReason` (`tools/evidence.mjs`) on the same inputs.
// Stage 0 is given the keys it holds once the judge on origin/main knows the change key (every
// checkout since #263): `record` and `change` are the product's key, `content` the content key of
// #155, which the product does not compute.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

interface Stage0Keys {
  change: string;
  content: string;
  record: string;
}

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/evidence.mjs")).href)) as {
  rewriteReason: (input: Omit<RewriteInput, "current"> & { keys: Stage0Keys }) => string | null;
};

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const CONTENT = "c".repeat(64);

/** A stored run that passed, recorded with the current key; `over` replaces fields. */
function input(over: Partial<RewriteInput> & { stored?: RewriteInput["stored"] } = {}) {
  return {
    stored: { changeHash: KEY, exitCode: 0 },
    storedTranscript: "ok 1\n",
    exitCode: 0,
    output: "ok 2\n",
    current: KEY,
    refresh: false,
    ...over,
  } satisfies RewriteInput;
}

/** Stage 0's reason for the same input. */
function stage0Reason({ current, ...rest }: RewriteInput): string | null {
  return stage0.rewriteReason({
    ...rest,
    keys: { change: current, content: CONTENT, record: current },
  });
}

const CASES: [string, RewriteInput, string | null][] = [
  ["unchanged, output differs (no --expect-output)", input(), null],
  [
    "unchanged, output differs, verdict still a match",
    input({
      stored: { changeHash: KEY, exitCode: 0, expectOutput: "^ok \\d$" },
    }),
    null,
  ],
  [
    "unchanged, verdict still no match",
    input({ stored: { changeHash: KEY, exitCode: 0, expectOutput: "^bye$" } }),
    null,
  ],
  [
    "ANSI codes are stripped before matching",
    input({
      stored: { changeHash: KEY, exitCode: 0, expectOutput: "^ok$" },
      storedTranscript: "\u001b[32mok\u001b[0m\n",
      output: "ok\n",
    }),
    null,
  ],
  [
    "the pattern matches any line (flag m)",
    input({
      stored: { changeHash: KEY, exitCode: 0, expectOutput: "^ok$" },
      storedTranscript: "first\nok\n",
      output: "ok\nlast\n",
    }),
    null,
  ],
  ["--refresh", input({ refresh: true }), "--refresh"],
  [
    "--refresh before a missing changeHash",
    input({ refresh: true, stored: { exitCode: 0 } }),
    "--refresh",
  ],
  ["no changeHash", input({ stored: { exitCode: 0 } }), "no changeHash"],
  ["another change key", input({ current: OTHER }), "the branch's change differs"],
  [
    "another change key before another exit code",
    input({ current: OTHER, exitCode: 1 }),
    "the branch's change differs",
  ],
  ["another exit code", input({ exitCode: 1 }), "exit code 0 → 1"],
  [
    "another exit code before a flipped verdict",
    input({
      stored: { changeHash: KEY, exitCode: 2, expectOutput: "^ok$" },
      storedTranscript: "ok\n",
      output: "nope\n",
    }),
    "exit code 2 → 0",
  ],
  [
    "the verdict flips to no match",
    input({
      stored: { changeHash: KEY, exitCode: 0, expectOutput: "^ok$" },
      storedTranscript: "ok\n",
      output: "not ok\n",
    }),
    "output no longer matches /^ok$/",
  ],
  [
    "the verdict flips to a match",
    input({
      stored: { changeHash: KEY, exitCode: 0, expectOutput: "^ok$" },
      storedTranscript: "nope\n",
      output: "ok\n",
    }),
    "output matches /^ok$/ now",
  ],
];

describe("rewrite reason", () => {
  it.each(CASES)("rewrite reason: %s, the same as Stage 0's", (_name, given, expected) => {
    expect(rewriteReason(given)).toBe(expected);
    expect(stage0Reason(given)).toBe(expected);
  });

  // The one difference: the product knows no content key, so a run that holds it is a run whose
  // changeHash is not the change key now. Both rewrite it.
  it("rewrite reason for a run holding the content key of #155: rewritten by both, named apart", () => {
    const given = input({ stored: { changeHash: CONTENT, exitCode: 0 } });
    expect(rewriteReason(given)).toBe("the branch's change differs");
    expect(stage0Reason(given)).toBe("recorded with the other key");
  });
});
