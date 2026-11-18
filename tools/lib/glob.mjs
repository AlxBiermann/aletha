// Glob matching for repo-relative POSIX paths. `path.matchesGlob` does not let `**` cross
// dot-directories (`**/x` misses `a/.hidden/x`), so patterns are compiled here instead.
// Supported: `**` as a whole segment (zero or more directories), `*` and `?` within a segment.
// Wildcards match line terminators too (\n, \r, U+2028, U+2029): Git allows them in file names.
// Every other character is literal; the policy validators reject `{`, `}`, `[`, `]` and `!`.
// Matching ignores case: on a case-insensitive checkout `Tools/x` is the file `tools/x`.

const compiled = new Map();

function escape(char) {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function compile(pattern) {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      const startsSegment = i === 0 || pattern[i - 1] === "/";
      const next = pattern[i + 2];
      if (startsSegment && next === "/") {
        source += "(?:[^/]*/)*";
        i += 2;
        continue;
      }
      if (startsSegment && next === undefined) {
        // Any character: `.` stops at the line terminators \n, \r, U+2028 and U+2029.
        source += "[\\s\\S]*";
        i += 1;
        continue;
      }
    }
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += escape(char);
  }
  return new RegExp(`^${source}$`, "i");
}

function matches(file, pattern) {
  let regex = compiled.get(pattern);
  if (!regex) {
    regex = compile(pattern);
    compiled.set(pattern, regex);
  }
  return regex.test(file);
}

/** First pattern that matches `file`, or null. */
export function firstMatch(file, patterns) {
  return patterns.find((pattern) => matches(file, pattern)) ?? null;
}

export function matchesAny(file, patterns) {
  return firstMatch(file, patterns) !== null;
}
