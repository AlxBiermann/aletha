// Gate check `codeowners` (phase `static`): `.github/CODEOWNERS` of the judged tree must equal the
// rendering of that tree's `.aletha/policy.json`. Both are read as data; the renderer is this
// file (Node builtins only), so the judge never loads PR code and needs no promoted bundle. It is
// byte for byte the product's `renderCodeowners` (`packages/core/src/codeowners.ts`, printed by
// `aletha gate codeowners`): `fixtures/codeowners/` pins the text and the refusal lines of both.
//
// The file fails closed (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners):
// everything is owned, the `agentPaths` allowlist is unowned, and the protected patterns are owned
// again; the last matching line wins. GitHub reads it from the PR's base branch and skips invalid
// lines, so it is generated and checked rather than hand-edited.
//
// CODEOWNERS paths are case sensitive, the policy's `protectedPaths` matching is not. A case
// variant of a protected name inside `agentPaths` (`packages/x/Scripts/a.mjs`) therefore needs a
// human by `humanMergeFiles` and is owned by nobody; no rendering can list every casing, so the
// check refuses a tree that holds such a file (#141, `unownedProtectedLines`).
//
// CLI: node tools/gate/checks/codeowners.mjs [--write]
//   no flag: check the file (exit 1 naming the first differing line)
//   --write: regenerate the file from the policy
import { lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { committablePaths } from "../../lib/git.mjs";
import { firstMatch } from "../../lib/glob.mjs";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { displayName, outsideAgentPaths } from "./protected-paths.mjs";

/** The generated file, relative to the repo root: the first place GitHub looks. */
export const CODEOWNERS_FILE = ".github/CODEOWNERS";

const USAGE = "usage: node tools/gate/checks/codeowners.mjs [--write]";

/** The rendered file's header; the product renders the same three lines. */
const HEADER = [
  "# Generated from .aletha/policy.json (codeOwner, agentPaths, protectedPaths); do not edit.",
  "# Regenerate: aletha gate codeowners > .github/CODEOWNERS",
  "# Everything is owned, agentPaths are not, protectedPaths are again: the last match wins.",
];

/**
 * Patterns CODEOWNERS cannot express as the policy means them: whitespace separates owners, `#`
 * starts a comment, `\` escapes, a control character has no place in the file, and a trailing `/`
 * makes CODEOWNERS match a whole directory where the policy matcher matches no file.
 */
const INEXPRESSIBLE = /[\s#\\\p{Cc}]|\/$/u;
const INEXPRESSIBLE_REASON = "whitespace, a control character, # or \\, or a trailing /";

/** The policy cannot be rendered; `issues` holds one `<key.path>: <message>` line per problem. */
export class CodeownersError extends Error {
  constructor(issues) {
    super(issues.join("\n"));
    this.name = "CodeownersError";
    this.issues = issues;
  }
}

// A policy glob as a CODEOWNERS pattern: one starting with `**/` stays, any other gets a leading
// `/` (anchored at the root, as the policy matcher is).
function translate(pattern) {
  return pattern.startsWith("**/") ? pattern : `/${pattern}`;
}

/** A refusal line per inexpressible pattern; every UTF-16 unit outside printable ASCII escaped. */
function inexpressible(key, patterns) {
  return patterns.flatMap((pattern, index) => {
    if (!INEXPRESSIBLE.test(pattern)) return [];
    const shown = JSON.stringify(pattern).replace(
      /[^\x20-\x7e]/g,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    return [`${key}.${index}: CODEOWNERS cannot express ${INEXPRESSIBLE_REASON} in ${shown}`];
  });
}

/**
 * The exact `.github/CODEOWNERS` text for a validated `policy`: the header, `* @<codeOwner>`, one
 * unowned line per `agentPaths` pattern, one `@<codeOwner>` line per `protectedPaths` pattern,
 * `\n`-terminated. Throws a `CodeownersError` when `codeOwner` or `agentPaths` is missing, or
 * naming the index of every pattern CODEOWNERS cannot express (agentPaths first).
 */
export function renderCodeowners(policy) {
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
    ...HEADER,
    `* ${owner}`,
    ...agentPaths.map(translate),
    ...protectedPaths.map((pattern) => `${translate(pattern)} ${owner}`),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * The first line where `actual` differs from `expected` (1-based) as
 * `{ line, expected, actual }`, `null` standing for "end of file"; `null` when they are equal.
 */
export function codeownersDifference(expected, actual) {
  if (expected === actual) return null;
  const want = expected.split("\n");
  const have = actual.split("\n");
  let index = 0;
  while (want[index] === have[index]) index++;
  return { line: index + 1, expected: want[index] ?? null, actual: have[index] ?? null };
}

function shownLine(line) {
  return line === null ? "(end of file)" : JSON.stringify(line);
}

/** The rendering of the policy under `root`, or `{ error }` with the lines that explain why not. */
function expectedText(root) {
  try {
    return { text: renderCodeowners(loadPolicy(root)) };
  } catch (error) {
    if (!(error instanceof CodeownersError)) return { error: error.message };
    const lines = error.issues.map((issue) => `  ${issue}`);
    return {
      error: [`cannot render ${CODEOWNERS_FILE} from ${POLICY_FILE}:`, ...lines].join("\n"),
    };
  }
}

/**
 * The text of the tree's `.github/CODEOWNERS`, or `{ error }`. Only a regular file counts: GitHub
 * reads a symlink's blob (its target path), not the file it points to.
 */
function actualText(root) {
  const file = join(root, CODEOWNERS_FILE);
  try {
    if (!lstatSync(file).isFile()) {
      return { error: `${CODEOWNERS_FILE} must be a regular file, not a symlink or directory` };
    }
    return { text: readFileSync(file, "utf8") };
  } catch (error) {
    return { error: `${CODEOWNERS_FILE}: cannot read (${error.message})` };
  }
}

/** What follows `<file> ← <pattern>` on a hit line; `aletha gate codeowners --check` prints the same. */
const UNOWNED =
  "a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths";

/**
 * The non-ASCII characters that a Unicode case mapping (upper, lower, or one after the other)
 * turns into ASCII letters only, with those letters: the long s and the Kelvin sign, the sharp s
 * in both cases, the dotless i, and the Latin ligatures U+FB00 to U+FB06. The `i` flag of the glob
 * matcher keeps each apart from its letters, while a file system that ignores case may not: APFS
 * opens `tsconfig.json` for `t\u017fconfig.json` and for `tscon\ufb01g.json`.
 */
const ASCII_FOLDS = {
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
function caseVariantOf(file, protectedPaths) {
  const folded = file.replace(
    /[\u00df\u0131\u017f\u1e9e\u212a\ufb00-\ufb06]/g,
    (char) => ASCII_FOLDS[char],
  );
  return firstMatch(file, protectedPaths) ?? firstMatch(folded, protectedPaths);
}

/**
 * One line per file of `files` that nobody owns in the rendered CODEOWNERS although it carries a
 * protected name, in input order: an `agentPaths` pattern matches it (case sensitive, so the file
 * is unowned), no `protectedPaths` pattern matches it case-sensitively (so no line owns it again),
 * and one matches it with case ignored (`caseVariantOf`: the matcher of `humanMergeFiles` first,
 * so every file that verdict sends to a human for a protected pattern and that is unowned is
 * listed). Without `agentPaths`: none. The product's `unownedProtectedFiles` (packages/core) gives
 * the same files and patterns; `fixtures/codeowners/unowned.json` pins the lines of both.
 */
export function unownedProtectedLines(files, policy) {
  const { protectedPaths, agentPaths } = policy;
  if (agentPaths === undefined) return [];
  const lines = [];
  for (const file of files) {
    if (outsideAgentPaths(file, agentPaths)) continue;
    if (firstMatch(file, protectedPaths, { caseSensitive: true }) !== null) continue;
    const pattern = caseVariantOf(file, protectedPaths);
    if (pattern !== null) lines.push(`${displayName(file)} ← ${pattern}: ${UNOWNED}`);
  }
  return lines;
}

/**
 * The unowned-file lines of the tree at `root`, or `{ error }`: git cannot list its files (no git
 * work tree), or `committablePaths` refuses a name, whose message stands as it is.
 */
function unownedInTree(root) {
  try {
    return { lines: unownedProtectedLines(committablePaths(root), loadPolicy(root)) };
  } catch (error) {
    if (!error.message.startsWith("git ")) return { error: error.message };
    const reason = error.message.split("\n")[0];
    return { error: `cannot list the tree's files (${reason}); run it in the repository` };
  }
}

/**
 * Gate check: `{ status: "pass" }`, or `{ status: "fail", output }` naming the first difference
 * between the file and the rendering or, when they are equal, every file the rendering leaves
 * unowned although it carries a protected name.
 */
export function check(root = ROOT) {
  const expected = expectedText(root);
  if (expected.error !== undefined) return { status: "fail", output: expected.error };
  const actual = actualText(root);
  if (actual.error !== undefined) return { status: "fail", output: actual.error };
  const difference = codeownersDifference(expected.text, actual.text);
  if (difference !== null) {
    const output = [
      `${CODEOWNERS_FILE} differs from the rendering of ${POLICY_FILE} at line ${difference.line}`,
      `  expected: ${shownLine(difference.expected)}`,
      `  found:    ${shownLine(difference.actual)}`,
    ];
    return { status: "fail", output: output.join("\n") };
  }
  const unowned = unownedInTree(root);
  if (unowned.error !== undefined) return { status: "fail", output: unowned.error };
  if (unowned.lines.length > 0) return { status: "fail", output: unowned.lines.join("\n") };
  return { status: "pass" };
}

/**
 * Writes the rendering of the policy under `root` to `.github/CODEOWNERS` as a regular file (a
 * symlink there is replaced, never written through); `{ error }` when the policy cannot render.
 */
function write(root) {
  const expected = expectedText(root);
  if (expected.error !== undefined) return expected;
  const file = join(root, CODEOWNERS_FILE);
  rmSync(file, { force: true });
  writeFileSync(file, expected.text);
  return {};
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
    console.error(USAGE);
    process.exit(1);
  }
  if (args[0] === "--write") {
    const { error } = write(ROOT);
    if (error === undefined) console.log(`codeowners: wrote ${CODEOWNERS_FILE}`);
    else console.error(`codeowners: ${error}`);
    process.exitCode = error === undefined ? 0 : 1;
  } else {
    const result = check();
    if (result.status === "pass") console.log(`codeowners ok: ${CODEOWNERS_FILE}`);
    else console.error(`codeowners: ${result.output}`);
    process.exitCode = result.status === "pass" ? 0 : 1;
  }
}
