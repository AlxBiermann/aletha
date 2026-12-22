// 18 of the 19 check ids of this repository's `.aletha/gate.json`, in file order: the board of three
// columns leaves out `proof-rules`. The stop hook leaves `test` out; in the example run `evidence`
// is the red one.
export const CHECKS = [
  "format",
  "lint",
  "typecheck",
  "test",
  "boundaries",
  "dead-code",
  "repo-files",
  "secrets",
  "actions-pinned",
  "codeowners",
  "skills",
  "agents-md",
  "corrections",
  "feature-map",
  "map-drift",
  "ratchet",
  "evidence",
  "review",
];
export const FAILS = CHECKS.indexOf("evidence");
export const SKIPS = CHECKS.indexOf("test");

/** A bar's length in the miniature board, 3 to 6, from the length of the check's id. */
export const BARS = CHECKS.map((id) => Math.max(3, Math.min(6, Math.round(id.length / 2.3))));
