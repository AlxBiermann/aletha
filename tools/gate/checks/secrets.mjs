// Secret scan over every file git would commit from the judged tree (tracked plus untracked,
// minus ignored), evidence transcripts included: a proof run can print a token into a transcript
// that is then committed. Findings name file, line and family and show only the family's prefix,
// so the report itself never carries the secret. There is no allowlist: tests and proofs build
// secret-shaped strings at run time.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, run } from "../../lib/sh.mjs";

/** Bytes searched for a NUL to tell binary files from text, as git does. */
const BINARY_PROBE = 8000;

/**
 * Pattern families. `prefix` is a capture group: the only part of a match a finding shows.
 * Boundaries (`(?<![\w-])`, `(?![\w-])`) keep a family from matching inside a longer word.
 */
export const SECRET_PATTERNS = [
  { family: "GitHub token", regex: /(?<![\w-])(gh[pousr]_)[A-Za-z0-9]{36}(?![\w-])/g },
  {
    family: "GitHub fine-grained token",
    regex: /(?<![\w-])(github_pat_)[A-Za-z0-9_]{82}(?![\w-])/g,
  },
  { family: "AWS access key id", regex: /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g },
  {
    family: "private key",
    regex: /(-----BEGIN )(?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  { family: "Slack token", regex: /(?<![\w-])(xox[abprs]-)[A-Za-z0-9-]{10,}/g },
  { family: "npm token", regex: /(?<![\w-])(npm_)[A-Za-z0-9]{36}(?![\w-])/g },
];

/** Findings `{ line, family, prefix }` in one text, in line order. Pure. */
export function findSecrets(text) {
  const findings = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    for (const { family, regex } of SECRET_PATTERNS) {
      for (const match of lines[i].matchAll(regex)) {
        findings.push({ line: i + 1, family, prefix: match[1] });
      }
    }
  }
  return findings;
}

/** Whether `buffer` looks binary: a NUL in its first bytes. */
export function isBinary(buffer) {
  return buffer.subarray(0, BINARY_PROBE).includes(0);
}

/** The report line of one finding; the secret itself never appears in it. */
export function formatFinding(path, { line, family, prefix }) {
  return `${path}:${line}: ${family} (${prefix}…)`;
}

/** Tracked and untracked, non-ignored paths under `root`. */
function repoPaths(root) {
  const result = run("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root });
  if (result.code !== 0) throw new Error(`git ls-files failed:\n${result.out}`);
  return [...new Set(result.stdout.split("\0").filter((path) => path !== ""))].sort();
}

/** Content of a regular file, or null for symlinks, directories (submodules) and deleted files. */
function readRegularFile(root, path) {
  const file = join(root, path);
  try {
    if (!lstatSync(file).isFile()) return null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return readFileSync(file);
}

export function check(root = ROOT) {
  const paths = repoPaths(root);
  const problems = [];
  let scanned = 0;
  for (const path of paths) {
    const content = readRegularFile(root, path);
    if (content === null || isBinary(content)) continue;
    scanned++;
    for (const finding of findSecrets(content.toString("utf8"))) {
      problems.push(formatFinding(path, finding));
    }
  }
  return problems.length === 0
    ? { status: "pass", output: `${scanned} text files scanned` }
    : {
        status: "fail",
        output: [
          ...problems,
          `${problems.length} secret(s) found in ${scanned} text files (matches redacted)`,
        ].join("\n"),
      };
}
