// Secret scan over every file git would commit from the judged tree (tracked plus untracked,
// minus ignored), evidence transcripts included: a proof run can print a token into a transcript
// that is then committed. Findings name file, line and family and show only the family's prefix,
// so the report itself never carries the secret. There is no allowlist: tests and proofs build
// secret-shaped strings at run time. The `secrets` row of `.aletha/gate.json` runs this file of
// the judge (`$ALETHA_GATE_JUDGE`, #394), Stage 0's check before.
// Usage: node tools/gate/checks/secrets.mjs --root <dir>
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRow, main } from "./tool.mjs";
import { committablePaths, deletedPaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

/**
 * Pattern families. `prefix` is a capture group: the only part of a match a finding shows.
 * Boundaries (`(?<![\w-])`, `(?![\w-])`) keep a family from matching inside a longer word.
 * Installation tokens (`ghs_`, also the Actions `GITHUB_TOKEN`) are no longer 36 characters:
 * GitHub issues `ghs_<app id>_<JWT>` (about 520 characters) since 2026-04.
 */
export const SECRET_PATTERNS = [
  { family: "GitHub token", regex: /(?<![\w-])(gh[pour]_)[A-Za-z0-9]{36}(?![\w-])/g },
  { family: "GitHub installation token", regex: /(?<![\w-])(ghs_)[A-Za-z0-9._-]{36,}/g },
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

/**
 * Findings `{ line, family, prefix }` in one text, in line order. Pure. The patterns are ASCII,
 * so callers decode bytes as latin1: every byte stays one character, and a NUL or invalid UTF-8
 * byte next to a secret cannot hide it.
 */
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

/** The report line of one finding; the secret itself never appears in it. */
export function formatFinding(path, { line, family, prefix }) {
  return `${path}:${line}: ${family} (${prefix}…)`;
}

/**
 * Content of a regular file, or null for symlinks, directories (submodules) and tracked files
 * deleted from the working tree. Any other path that cannot be read is an error naming it.
 */
function readRegularFile(root, path, deleted) {
  const file = join(root, path);
  try {
    return lstatSync(file).isFile() ? readFileSync(file) : null;
  } catch (error) {
    if (error.code === "ENOENT" && deleted.has(path)) return null;
    throw new Error(`${path}: cannot read it (${error.code})`, { cause: error });
  }
}

/**
 * Findings in a file's bytes, read as latin1. Text with NUL bytes (UTF-16, binary) is scanned
 * again without them, so a token stored as UTF-16 is found too; duplicates are dropped.
 */
export function findSecretsInBytes(buffer) {
  const text = buffer.toString("latin1");
  const findings = findSecrets(text);
  if (!text.includes("\0")) return findings;
  const seen = new Set(findings.map((f) => `${f.line}\0${f.family}`));
  for (const finding of findSecrets(text.replaceAll("\0", ""))) {
    if (!seen.has(`${finding.line}\0${finding.family}`)) findings.push(finding);
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function check(root = ROOT) {
  const paths = committablePaths(root);
  const deleted = new Set(deletedPaths(root));
  const problems = [];
  let scanned = 0;
  for (const path of paths) {
    let content;
    try {
      content = readRegularFile(root, path, deleted);
    } catch (error) {
      problems.push(error.message);
      continue;
    }
    if (content === null) continue;
    scanned++;
    for (const finding of findSecretsInBytes(content)) {
      problems.push(formatFinding(path, finding));
    }
  }
  if (problems.length > 0) {
    return {
      status: "fail",
      output: [
        ...problems,
        `${problems.length} problem(s) in ${scanned} files (matches redacted)`,
      ].join("\n"),
    };
  }
  if (scanned === 0) {
    return { status: "fail", output: `no file to scan under ${root}; is it a git work tree?` };
  }
  return { status: "pass", output: `${scanned} files scanned` };
}

if (import.meta.main) main("secrets.mjs", checkRow(check));
