// Gate check `codeowners` (phase `static`): `.github/CODEOWNERS` of the judged tree must equal the
// rendering of that tree's `.trellis/policy.json`. Both are read as data; the renderer is this
// file (Node builtins only), so the judge never loads PR code and needs no promoted bundle. It is
// byte for byte the product's `renderCodeowners` (`packages/core/src/codeowners.ts`, printed by
// `trellis gate codeowners`): `fixtures/codeowners/` pins the text and the refusal lines of both.
//
// The file fails closed (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners):
// everything is owned, the `agentPaths` allowlist is unowned, and the protected patterns are owned
// again; the last matching line wins. GitHub reads it from the PR's base branch and skips invalid
// lines, so it is generated and checked rather than hand-edited.
//
// CLI: node tools/gate/checks/codeowners.mjs [--write]
//   no flag: check the file (exit 1 naming the first differing line)
//   --write: regenerate the file from the policy
import { lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";

/** The generated file, relative to the repo root: the first place GitHub looks. */
export const CODEOWNERS_FILE = ".github/CODEOWNERS";

const USAGE = "usage: node tools/gate/checks/codeowners.mjs [--write]";

/** The rendered file's header; the product renders the same three lines. */
const HEADER = [
  "# Generated from .trellis/policy.json (codeOwner, agentPaths, protectedPaths); do not edit.",
  "# Regenerate: trellis gate codeowners > .github/CODEOWNERS",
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

/** Gate check: `{ status: "pass" }`, or `{ status: "fail", output }` naming the first difference. */
export function check(root = ROOT) {
  const expected = expectedText(root);
  if (expected.error !== undefined) return { status: "fail", output: expected.error };
  const actual = actualText(root);
  if (actual.error !== undefined) return { status: "fail", output: actual.error };
  const difference = codeownersDifference(expected.text, actual.text);
  if (difference === null) return { status: "pass" };
  const output = [
    `${CODEOWNERS_FILE} differs from the rendering of ${POLICY_FILE} at line ${difference.line}`,
    `  expected: ${shownLine(difference.expected)}`,
    `  found:    ${shownLine(difference.actual)}`,
  ];
  return { status: "fail", output: output.join("\n") };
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
