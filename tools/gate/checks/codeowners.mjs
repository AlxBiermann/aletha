// The regeneration command of `.github/CODEOWNERS` (decided on #25): writes the rendering of this
// checkout's `.aletha/policy.json`. The renderer (Node builtins only) is byte for byte the
// product's `renderCodeowners` (`packages/core/src/codeowners.ts`, printed by
// `aletha gate codeowners`): `fixtures/codeowners/` pins the text and the refusal lines of both.
// The gate row `codeowners` checks the file with the built-in `aletha/codeowners` since #593
// (`aletha gate codeowners --check .github/CODEOWNERS` in the judged tree); its fix names this
// command.
//
// The file fails closed (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners):
// everything is owned, the `agentPaths` allowlist is unowned, and the protected patterns are owned
// again; the last matching line wins. GitHub reads it from the PR's base branch and skips invalid
// lines, so it is generated and checked rather than hand-edited.
//
// CLI: node tools/gate/checks/codeowners.mjs --write
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";

/** The generated file, relative to the repo root: the first place GitHub looks. */
export const CODEOWNERS_FILE = ".github/CODEOWNERS";

const USAGE =
  "usage: node tools/gate/checks/codeowners.mjs --write (to check the file: pnpm gate --only codeowners)";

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
  if (args.length !== 1 || args[0] !== "--write") {
    console.error(USAGE);
    process.exitCode = 1;
  } else {
    const { error } = write(ROOT);
    if (error === undefined) console.log(`codeowners: wrote ${CODEOWNERS_FILE}`);
    else console.error(`codeowners: ${error}`);
    process.exitCode = error === undefined ? 0 : 1;
  }
}
