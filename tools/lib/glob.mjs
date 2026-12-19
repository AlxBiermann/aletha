// Glob matching for repo-relative POSIX paths. `path.matchesGlob` does not let `**` cross
// dot-directories (`**/x` misses `a/.hidden/x`), so patterns are compiled here instead.
// Supported: `**` as a whole segment (zero or more directories), `*` and `?` within a segment.
// Wildcards match line terminators too (\n, \r, U+2028, U+2029): Git allows them in file names.
// Every other character is literal; the policy validators and the ticket Scope lint reject
// `UNSUPPORTED_GLOB`.
// Matching ignores case by default: on a case-insensitive checkout `Tools/x` is the file `tools/x`,
// so a protected pattern must catch it. `{ caseSensitive: true }` is for allowlists (`agentPaths`):
// CODEOWNERS paths are case sensitive, so `Packages/x` must not count as `packages/**`. Both
// choices fail closed. The product matcher (`packages/core/src/policy-paths.ts`) does the same.

/** Characters this matcher treats literally, so a pattern using them silently matches nothing. */
export const UNSUPPORTED_GLOB = /[{}[\]!]/;

const compiled = new Map();

function segmentToken(char) {
  if (char === "*") return "[^/]*";
  if (char === "?") return "[^/]";
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function isGlobstar(pattern, i) {
  return (
    pattern[i] === "*" &&
    pattern[i + 1] === "*" &&
    (i === 0 || pattern[i - 1] === "/") &&
    (i + 2 === pattern.length || pattern[i + 2] === "/")
  );
}

function compile(pattern, flags) {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    if (!isGlobstar(pattern, i)) {
      source += segmentToken(pattern[i]);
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

function matches(file, pattern, flags) {
  const key = `${flags}:${pattern}`;
  let regex = compiled.get(key);
  if (!regex) {
    regex = compile(pattern, flags);
    compiled.set(key, regex);
  }
  return regex.test(file);
}

/** First pattern that matches `file`, or null; case is ignored unless `caseSensitive`. */
export function firstMatch(file, patterns, { caseSensitive = false } = {}) {
  const flags = caseSensitive ? "" : "i";
  return patterns.find((pattern) => matches(file, pattern, flags)) ?? null;
}
