// Not a gate check: CI job `protected-paths` and `tools/ticket.mjs ship` use it to decide whether a
// change needs a human merge: a file matching `protectedPaths` (case ignored), or, when the policy
// has the code-owner model, a file matching no `agentPaths` pattern (case sensitive).
// CLI: node tools/gate/checks/protected-paths.mjs --files-from <file> [-z]
//   default: one path per line, trimmed, blank lines skipped (for hand use)
//   -z: NUL-separated, each name verbatim (what CI passes; git allows a newline in a name)
// The product command `aletha gate protected-paths` (packages/cli/src/gate) must give the same
// output and exit code on the same input; fixtures/protected-paths/lists.json pins both, and
// fixtures/protected-paths/agent-paths.json pins the verdicts of both `humanMergeFiles`.
import { readFileSync } from "node:fs";
import { firstMatch } from "../../lib/glob.mjs";
import { loadPolicy } from "../../lib/policy.mjs";

const USAGE = "usage: node tools/gate/checks/protected-paths.mjs --files-from <file> [-z]";
const NUL_IN_LINES = "the list holds a NUL byte; pass -z to read it NUL-separated";

/** The `pattern` of a file that matches neither a protected pattern nor an `agentPaths` pattern. */
export const OUTSIDE_AGENT_PATHS = "(outside agentPaths)";

/** Files that match `policy.protectedPaths`, each with the first matching pattern. */
export function protectedFiles(files, policy) {
  const hits = [];
  for (const file of files) {
    const pattern = firstMatch(file, policy.protectedPaths);
    if (pattern !== null) hits.push({ file, pattern });
  }
  return hits;
}

/** Whether `file` matches none of `agentPaths` (case sensitive, anchored). */
export function outsideAgentPaths(file, agentPaths) {
  return firstMatch(file, agentPaths, { caseSensitive: true }) === null;
}

function humanMergePattern(file, protectedPaths, agentPaths) {
  const pattern = firstMatch(file, protectedPaths);
  if (pattern !== null || agentPaths === undefined) return pattern;
  return outsideAgentPaths(file, agentPaths) ? OUTSIDE_AGENT_PATHS : null;
}

/**
 * The `files` that need a human merge under `policy`, in input order: a file matching a
 * `protectedPaths` pattern with its first such pattern; otherwise, when the policy has
 * `agentPaths`, a file matching none of them with `OUTSIDE_AGENT_PATHS`. Without `agentPaths`
 * this equals `protectedFiles`. The product's `humanMergeFiles` (packages/core) gives the same.
 */
export function humanMergeFiles(files, policy) {
  const { protectedPaths, agentPaths } = policy;
  const hits = [];
  for (const file of files) {
    const pattern = humanMergePattern(file, protectedPaths, agentPaths);
    if (pattern !== null) hits.push({ file, pattern });
  }
  return hits;
}

/**
 * The paths in a `--files-from` list. Line mode: one per line, trimmed, blank lines skipped; a NUL
 * byte throws, since such a list is NUL-separated and would be read as one name. NUL mode (`-z`):
 * NUL-separated records taken verbatim; only an empty last record is dropped, so a list ending in
 * NUL and one without the final NUL give the same paths.
 */
export function parseFileList(text, nul) {
  if (!nul) {
    if (text.includes("\0")) throw new Error(NUL_IN_LINES);
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  }
  const records = text.split("\0");
  if (records.at(-1) === "") records.pop();
  return records;
}

/** C0 controls, DEL, C1 controls, and the Unicode line and paragraph separators. */
function isControl(codePoint) {
  return (
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}

/**
 * A file name as printed on a hit line, so each hit stays one unambiguous line: JSON-quoted (with
 * DEL, C1 controls, U+2028 and U+2029 escaped too) when the name is empty, contains a control
 * character or `←`, starts with `"`, or starts or ends with whitespace; otherwise as is.
 */
export function displayName(file) {
  let hasControl = false;
  for (const char of file) hasControl ||= isControl(char.codePointAt(0));
  const plain =
    file !== "" &&
    !hasControl &&
    !file.startsWith('"') &&
    !file.includes("←") &&
    file.trim() === file;
  if (plain) return file;
  let quoted = "";
  for (const char of JSON.stringify(file)) {
    const codePoint = char.codePointAt(0);
    quoted += isControl(codePoint) ? `\\u${codePoint.toString(16).padStart(4, "0")}` : char;
  }
  return quoted;
}

/** Parses `--files-from <file>` and `-z` in any order; `null` on anything else. */
function parseArgs(args) {
  let listFile;
  let nul = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-z") nul = true;
    else if (args[i] === "--files-from" && listFile === undefined && i + 1 < args.length) {
      i += 1;
      listFile = args[i];
    } else return null;
  }
  return listFile === undefined ? null : { listFile, nul };
}

function printHits(hits) {
  console.log("protected paths touched; this change needs a human merge:");
  for (const { file, pattern } of hits) console.log(`${displayName(file)} ← ${pattern}`);
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === null) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    const files = parseFileList(readFileSync(parsed.listFile, "utf8"), parsed.nul);
    const hits = humanMergeFiles(files, loadPolicy());
    if (hits.length === 0) {
      console.log(`no protected paths touched (${files.length} files checked)`);
    } else {
      printHits(hits);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`protected-paths: ${error.message}`);
    process.exitCode = 1;
  }
}
