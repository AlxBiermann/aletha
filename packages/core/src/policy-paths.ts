import type { Policy } from "./policy.ts";

// Matching of repo-relative POSIX paths against `protectedPaths`, with the semantics of the Stage 0
// matcher `tools/lib/glob.mjs`; the shared cases in `fixtures/protected-paths/cases.json` pin both.
// `**` as a whole segment spans zero or more directories (dot-directories included), `*` and `?`
// stay within one segment, every other character is literal (`parsePolicy` rejects `{`, `}`, `[`,
// `]` and `!`). Wildcards match line terminators too (\n, \r, U+2028, U+2029): Git allows them in
// file names. `protectedPaths` matching ignores case: on a case-insensitive checkout `Tools/x` is
// the file `tools/x`. `agentPaths` matching is case sensitive, as CODEOWNERS is, so a case variant
// such as `Packages/x` lies outside the allowlist (`fixtures/protected-paths/agent-paths.json`).
//
// The two differ for one class, which `unownedProtectedFiles` names: a case variant of a protected
// name inside `agentPaths` (`packages/x/Scripts/a.mjs`, `docs/x/agents.md`). `humanMergeFiles`
// asks for a human, but CODEOWNERS owns only the pattern's own case, so nobody owns the file and
// code-owner review does not apply. `aletha gate codeowners --check` refuses such a file (#141).

/** A file that needs a human merge: the first protected pattern it matches, or `OUTSIDE_AGENT_PATHS`. */
export interface ProtectedFile {
  readonly file: string;
  readonly pattern: string;
}

/** The `pattern` of a file that matches neither a protected pattern nor an `agentPaths` pattern. */
export const OUTSIDE_AGENT_PATHS = "(outside agentPaths)";

const compiled = new Map<string, RegExp>();

function segmentToken(char: string): string {
  if (char === "*") return "[^/]*";
  if (char === "?") return "[^/]";
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function isGlobstar(pattern: string, i: number): boolean {
  return (
    pattern.startsWith("**", i) &&
    (i === 0 || pattern.charAt(i - 1) === "/") &&
    (i + 2 === pattern.length || pattern.charAt(i + 2) === "/")
  );
}

function compile(pattern: string, flags: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    if (!isGlobstar(pattern, i)) {
      source += segmentToken(pattern.charAt(i));
    } else if (i + 2 === pattern.length) {
      // Any character: `.` stops at the line terminators \n, \r, U+2028 and U+2029.
      source += "[\\s\\S]*";
      break;
    } else {
      source += "(?:[^/]*/)*";
      i += 2; // Consume the slash with ** so it can match zero directories.
    }
  }
  return new RegExp(`^${source}$`, flags);
}

/** The first of `patterns` that `file` matches, ignoring case unless `caseSensitive`. */
function firstMatch(
  file: string,
  patterns: readonly string[],
  caseSensitive: boolean,
): string | undefined {
  const flags = caseSensitive ? "" : "i";
  return patterns.find((pattern) => {
    const key = `${flags}:${pattern}`;
    let regex = compiled.get(key);
    if (regex === undefined) {
      regex = compile(pattern, flags);
      compiled.set(key, regex);
    }
    return regex.test(file);
  });
}

/** The `files` that match a `patterns` glob, in input order, each with its first matching pattern. */
export function protectedFiles(
  files: readonly string[],
  patterns: readonly string[],
): ProtectedFile[] {
  const hits: ProtectedFile[] = [];
  for (const file of files) {
    const pattern = firstMatch(file, patterns, false);
    if (pattern !== undefined) hits.push({ file, pattern });
  }
  return hits;
}

/**
 * The `files` that match one of `patterns`, in input order, matched case-sensitively as
 * `agentPaths` is. The `files` and `changed` keys of a gate check (`gate-config.ts`) use it.
 */
export function matchingFiles(files: readonly string[], patterns: readonly string[]): string[] {
  return files.filter((file) => firstMatch(file, patterns, true) !== undefined);
}

/**
 * The `files` that need a human merge under `policy`, in input order: a file matching a
 * `protectedPaths` pattern (case ignored) with its first such pattern; otherwise, when the policy
 * has `agentPaths`, a file matching none of them (case sensitive) with `OUTSIDE_AGENT_PATHS`.
 * Without `agentPaths` this equals `protectedFiles(files, policy.protectedPaths)`.
 */
export function humanMergeFiles(
  files: readonly string[],
  policy: Pick<Policy, "protectedPaths" | "agentPaths">,
): ProtectedFile[] {
  const { protectedPaths, agentPaths } = policy;
  const hits: ProtectedFile[] = [];
  for (const file of files) {
    const pattern = firstMatch(file, protectedPaths, false);
    if (pattern !== undefined) hits.push({ file, pattern });
    else if (agentPaths !== undefined && firstMatch(file, agentPaths, true) === undefined) {
      hits.push({ file, pattern: OUTSIDE_AGENT_PATHS });
    }
  }
  return hits;
}

/**
 * The non-ASCII characters that a Unicode case mapping (upper, lower, or one after the other)
 * turns into ASCII letters only, with those letters: the long s and the Kelvin sign, the sharp s
 * in both cases, the dotless i, and the Latin ligatures U+FB00 to U+FB06. A regular expression's
 * `i` flag without `u` keeps each apart from its letters, while a file system that ignores case
 * may not: APFS opens `tsconfig.json` for `t\u017fconfig.json` and for `tscon\ufb01g.json`
 * (measured over all code points: every entry but the dotless i).
 */
const ASCII_FOLDS: Readonly<Record<string, string>> = {
  "\u00df": "ss",
  "\u0131": "i",
  "\u017f": "s",
  "\u1e9e": "ss",
  "\u212a": "k",
  "\ufb00": "ff",
  "\ufb01": "fi",
  "\ufb02": "fl",
  "\ufb03": "ffi",
  "\ufb04": "ffl",
  "\ufb05": "st",
  "\ufb06": "st",
};

/**
 * The first `protectedPaths` pattern that `file` matches with case ignored: as `humanMergeFiles`
 * ignores it, or else after writing each `ASCII_FOLDS` character as its letters.
 */
function caseVariantOf(file: string, protectedPaths: readonly string[]): string | undefined {
  const folded = file.replace(
    /[\u00df\u0131\u017f\u1e9e\u212a\ufb00-\ufb06]/g,
    (char) => ASCII_FOLDS[char] ?? char,
  );
  return firstMatch(file, protectedPaths, false) ?? firstMatch(folded, protectedPaths, false);
}

/**
 * The `files` nobody owns in the rendered CODEOWNERS although they carry a protected name, in
 * input order, each with the first `protectedPaths` pattern it matches with case ignored. A file
 * is one when all three hold: an `agentPaths` pattern matches it (case sensitive, so CODEOWNERS
 * leaves it unowned), no `protectedPaths` pattern matches it case-sensitively (so no line owns it
 * again), and a `protectedPaths` pattern matches it with case ignored (`caseVariantOf`: the
 * matcher of `humanMergeFiles` first, so every file that verdict sends to a human for a protected
 * pattern and that is unowned is listed). Without `agentPaths`: none.
 */
export function unownedProtectedFiles(
  files: readonly string[],
  policy: Pick<Policy, "protectedPaths" | "agentPaths">,
): ProtectedFile[] {
  const { protectedPaths, agentPaths } = policy;
  if (agentPaths === undefined) return [];
  const hits: ProtectedFile[] = [];
  for (const file of matchingFiles(files, agentPaths)) {
    if (firstMatch(file, protectedPaths, true) !== undefined) continue;
    const pattern = caseVariantOf(file, protectedPaths);
    if (pattern !== undefined) hits.push({ file, pattern });
  }
  return hits;
}
