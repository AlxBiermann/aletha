// Matching of repo-relative POSIX paths against `protectedPaths`, with the semantics of the Stage 0
// matcher `tools/lib/glob.mjs`; the shared cases in `fixtures/protected-paths/cases.json` pin both.
// `**` as a whole segment spans zero or more directories (dot-directories included), `*` and `?`
// stay within one segment, every other character is literal (`parsePolicy` rejects `{`, `}`, `[`,
// `]` and `!`). Wildcards match line terminators too (\n, \r, U+2028, U+2029): Git allows them in
// file names. Matching ignores case: on a case-insensitive checkout `Tools/x` is the file `tools/x`.

/** A file that matches `protectedPaths`, with the first pattern it matches. */
export interface ProtectedFile {
  readonly file: string;
  readonly pattern: string;
}

const compiled = new Map<string, RegExp>();

function escape(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function compile(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern.charAt(i);
    if (char === "*" && pattern.charAt(i + 1) === "*") {
      const startsSegment = i === 0 || pattern.charAt(i - 1) === "/";
      const endsPattern = i + 2 === pattern.length;
      if (startsSegment && pattern.charAt(i + 2) === "/") {
        source += "(?:[^/]*/)*";
        i += 2;
        continue;
      }
      if (startsSegment && endsPattern) {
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

function matches(file: string, pattern: string): boolean {
  let regex = compiled.get(pattern);
  if (regex === undefined) {
    regex = compile(pattern);
    compiled.set(pattern, regex);
  }
  return regex.test(file);
}

/** The `files` that match a `patterns` glob, in input order, each with its first matching pattern. */
export function protectedFiles(
  files: readonly string[],
  patterns: readonly string[],
): ProtectedFile[] {
  const hits: ProtectedFile[] = [];
  for (const file of files) {
    const pattern = patterns.find((candidate) => matches(file, candidate));
    if (pattern !== undefined) hits.push({ file, pattern });
  }
  return hits;
}
