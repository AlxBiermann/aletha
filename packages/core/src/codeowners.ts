import type { Policy } from "./policy.ts";

// CODEOWNERS that fails closed (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners):
// everything is owned, the `agentPaths` allowlist is unowned, and the protected patterns are owned
// again; the last matching line wins and a line without owners leaves a path unowned. CODEOWNERS
// paths are case sensitive, so a case variant of an agent path (`Packages/x`) stays owned, and a
// case variant of a protected name inside an agent path (`packages/x/Scripts/a.mjs`) is owned by
// nobody: no rendering can list every casing, so `unownedProtectedFiles` (`policy-paths.ts`) names
// such files and `aletha gate codeowners --check` refuses a tree that holds one (#141).

/** The rendered file's header; it names the policy as the source and the regeneration command. */
const CODEOWNERS_HEADER = [
  "# Generated from .aletha/policy.json (codeOwner, agentPaths, protectedPaths); do not edit.",
  "# Regenerate: aletha gate codeowners > .github/CODEOWNERS",
  "# Everything is owned, agentPaths are not, protectedPaths are again: the last match wins.",
] as const;

/**
 * Patterns CODEOWNERS cannot express as the policy means them: whitespace separates owners, `#`
 * starts a comment, `\` escapes, a control character has no place in the file, and a trailing `/`
 * makes CODEOWNERS match a whole directory where the policy matcher matches no file.
 */
const INEXPRESSIBLE = /[\s#\\\p{Cc}]|\/$/u;
const INEXPRESSIBLE_REASON = "whitespace, a control character, # or \\, or a trailing /";

/** The policy cannot be rendered; `issues` holds one `<key.path>: <message>` line per problem. */
export class CodeownersError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "CodeownersError";
    this.issues = issues;
  }
}

// A policy glob as a CODEOWNERS pattern: one starting with `**/` stays, any other gets a leading `/`
// (anchored at the root, as the policy matcher is).
function translate(pattern: string): string {
  return pattern.startsWith("**/") ? pattern : `/${pattern}`;
}

/**
 * A refusal line for every pattern CODEOWNERS cannot express. The pattern is JSON-quoted with every
 * UTF-16 unit outside printable ASCII as `\uXXXX`, so DEL, C1 controls and invisible characters
 * show and the line stays one line of plain text.
 */
function inexpressible(key: string, patterns: readonly string[]): string[] {
  return patterns.flatMap((pattern, index) => {
    if (!INEXPRESSIBLE.test(pattern)) return [];
    const shown = JSON.stringify(pattern).replace(
      /[^\x20-\x7e]/g,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    return [
      `${key}.${String(index)}: CODEOWNERS cannot express ${INEXPRESSIBLE_REASON} in ${shown}`,
    ];
  });
}

/**
 * The exact `.github/CODEOWNERS` text for `policy`: the header, `* @<codeOwner>`, one unowned line
 * per `agentPaths` pattern, one `@<codeOwner>` line per `protectedPaths` pattern, `\n`-terminated.
 * Throws a `CodeownersError` when `codeOwner` or `agentPaths` is missing, or naming the index of
 * every pattern CODEOWNERS cannot express.
 */
export function renderCodeowners(
  policy: Pick<Policy, "codeOwner" | "agentPaths" | "protectedPaths">,
): string {
  const { codeOwner, agentPaths, protectedPaths } = policy;
  if (codeOwner === undefined || agentPaths === undefined) {
    throw new CodeownersError([
      "(root): codeOwner and agentPaths are required to render CODEOWNERS",
    ]);
  }
  const issues = [
    ...inexpressible("agentPaths", agentPaths),
    ...inexpressible("protectedPaths", protectedPaths),
  ];
  if (issues.length > 0) throw new CodeownersError(issues);
  const owner = `@${codeOwner}`;
  const lines = [
    ...CODEOWNERS_HEADER,
    `* ${owner}`,
    ...agentPaths.map(translate),
    ...protectedPaths.map((pattern) => `${translate(pattern)} ${owner}`),
  ];
  return `${lines.join("\n")}\n`;
}

/** The first line where `actual` differs from `expected`; `null` for "end of file". */
export interface CodeownersDifference {
  readonly line: number;
  readonly expected: string | null;
  readonly actual: string | null;
}

/** The first differing line of two CODEOWNERS texts (1-based), or `null` when they are equal. */
export function codeownersDifference(
  expected: string,
  actual: string,
): CodeownersDifference | null {
  if (expected === actual) return null;
  const want = expected.split("\n");
  const have = actual.split("\n");
  let index = 0;
  while (want[index] === have[index]) index++;
  return { line: index + 1, expected: want[index] ?? null, actual: have[index] ?? null };
}
