// Every `uses:` in a workflow or action definition names an immutable commit: a tag or branch can
// be moved to other code after review, a commit SHA cannot. The tag stays readable in a trailing
// comment (`uses: actions/checkout@<40-hex sha> # v7.0.1`), which update tools and reviewers read.
//
// The check reads lines, not YAML, so it accepts only a subset of YAML it can follow and fails
// closed on the rest. Outside block scalars (`run: |`, whose lines are text), a line must not:
// mention `uses` other than as one block line `uses: <ref>`; open a quoted scalar or flow
// collection it does not close; contain a backslash escape in a double-quoted scalar; or start a
// node with a tag (`!`), anchor (`&`), alias (`*`) or complex key (`?`). Each is a finding that
// names what to rewrite. Lines end at CRLF, CR, LF, U+0085, U+2028 and U+2029, as in YAML 1.1
// parsers.
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { committablePaths, deletedPaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILES = new Set(["action.yml", "action.yaml"]);
const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/;
const USES_BLOCK = /^\s*(?:-\s+)*uses:(?:\s+(.*))?$/;
const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@\s]+)?@[0-9a-f]{40}$/;
const USES_WORD = /(?<![\w-])uses(?![\w-])/i;
const DOCKER_DIGEST = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
const EXPRESSION = /\$\{\{.*?\}\}/g;
const BLOCK_SCALAR = /(?:^|\s)[|>][1-9+-]{0,2}$/;
const NODE_PROPERTY = /(?:^|[-:?]\s+|[[{,]\s*)[!&*]/;
const COMPLEX_KEY = /(?:^|-\s+|[[{,]\s*)\?(?:\s|$)/;
const FIX = "pin <owner>/<repo>@<40-hex commit sha> # <tag>";
const UNREADABLE = "write it as one block line: uses: <ref> # <tag>";

/** Splits a `uses:` value into the reference (quotes removed) and its trailing comment. */
function splitValue(value) {
  const quoted = /^(["'])(.*?)\1\s*(.*)$/.exec(value);
  const [ref, rest] = quoted ? [quoted[2], quoted[3]] : /^(\S*)\s*(.*)$/.exec(value).slice(1);
  const comment = /^#\s*(\S.*)?$/.exec(rest.trim());
  return { ref, comment: comment?.[1]?.trim() ?? null, extra: comment ? "" : rest.trim() };
}

/** Problems of one `uses:` value, or null when it is pinned. Pure. */
export function usesProblem(value) {
  const { ref, comment, extra } = splitValue(value.trim());
  if (ref.startsWith("./")) return null;
  if (DOCKER_DIGEST.test(ref)) return null;
  if (extra !== "") return `${ref} is followed by "${extra}", not a comment; ${FIX}`;
  if (!PINNED.test(ref)) return `${ref} is not pinned to a commit SHA; ${FIX}`;
  if (comment === null) return `${ref} has no trailing "# <tag>" comment; ${FIX}`;
  return null;
}

/**
 * One line outside block scalars, split at its comment: `code` (comment removed), `bare` (code
 * with quoted contents and `${{ }}` expressions blanked), and the first unreadable construct.
 */
function scanLine(line) {
  let quote = null;
  let bare = "";
  let problem = null;
  let end = line.length;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote === "'") {
      if (char === "'" && line[i + 1] === "'") i++;
      else if (char === "'") quote = null;
      if (quote === null) bare += "'";
      continue;
    }
    if (quote === '"') {
      if (char === "\\") problem ??= "a backslash escape in a double-quoted scalar";
      if (char === '"') {
        quote = null;
        bare += '"';
      }
      continue;
    }
    if (char === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      end = i;
      break;
    }
    if (char === "'" || char === '"') quote = char;
    bare += char;
  }
  if (quote !== null) problem ??= "a quoted scalar that continues on the next line";
  bare = bare.replace(EXPRESSION, "x").trimEnd();
  const opened = (bare.match(/[[{]/g) ?? []).length;
  const closed = (bare.match(/[\]}]/g) ?? []).length;
  if (opened !== closed) problem ??= "a flow collection that continues on the next line";
  if (NODE_PROPERTY.test(bare.trimStart())) problem ??= "a tag, anchor or alias";
  if (COMPLEX_KEY.test(bare.trimStart())) problem ??= "a complex key (`?`)";
  return { code: line.slice(0, end).trimEnd(), bare, problem };
}

/** Column whose deeper-indented lines belong to the block scalar this line opens. */
function blockParent(line) {
  const prefix = /^\s*(?:-\s+)*/.exec(line)[0];
  if (/^[|>]/.test(line.slice(prefix.length))) return prefix.trimEnd().length - 1;
  return prefix.length;
}

/** Problems in one workflow or action file's text, as `<path>:<line>: <problem>`. Pure. */
export function workflowProblems(path, text) {
  const problems = [];
  const lines = text.split(LINE_BREAK);
  let block = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = /^ */.exec(line)[0].length;
    if (block !== null) {
      if (line.trim() === "" || indent > block) continue;
      block = null;
    }
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const { code, bare, problem: unreadable } = scanLine(line);
    let problem = unreadable && `${unreadable}; the check cannot read it, rewrite the line`;
    if (problem === null && USES_WORD.test(code)) {
      const uses = USES_BLOCK.exec(code);
      problem = uses
        ? usesProblem(`${uses[1] ?? ""}${line.slice(code.length)}`)
        : `a "uses" the check cannot read as a block key; ${UNREADABLE}`;
    }
    if (problem) problems.push(`${path}:${i + 1}: ${problem}`);
    if (BLOCK_SCALAR.test(bare)) block = blockParent(line);
  }
  return problems;
}

/** Workflow files and action definitions (`action.yml`/`action.yaml`) git would commit. */
export function pinnedFiles(paths) {
  return paths.filter((path) => WORKFLOW.test(path) || ACTION_FILES.has(posix.basename(path)));
}

export function check(root = ROOT) {
  const deleted = new Set(deletedPaths(root));
  const files = pinnedFiles(committablePaths(root)).filter((path) => !deleted.has(path));
  if (files.length === 0) return { status: "skip", reason: "no workflow or action.yml files" };
  const problems = files.flatMap((path) =>
    workflowProblems(path, readFileSync(join(root, path), "utf8")),
  );
  return problems.length === 0
    ? { status: "pass", output: `${files.length} workflow and action files ok` }
    : { status: "fail", output: problems.join("\n") };
}
