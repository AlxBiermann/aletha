// Every `uses:` in a workflow or action definition names an immutable commit: a tag or branch can
// be moved to other code after review, a commit SHA cannot. The tag stays readable in a trailing
// comment (`uses: actions/checkout@<40-hex sha> # v7.0.1`), which update tools and reviewers read.
//
// The check reads lines, not YAML. So that every `uses` key a YAML parser sees is one it reads, it
// accepts a positive grammar and reports every other line. Outside block scalars (`run: |`, whose
// lines are text) a line is blank, a comment, a column-0 document marker, a bare `-`, a block
// mapping entry `<plain key>: <value>` or a sequence entry `- <value>`, both after any `- `
// prefixes. A value is a block scalar header, a single-quoted scalar, a double-quoted scalar
// without backslash escapes, a one-line flow sequence of plain words or quoted scalars, or a plain
// scalar that does not start with a YAML indicator and holds no `: ` or ` #`, followed only by an
// optional comment. A line indented under a scalar value (YAML folds it into the value) and a
// block scalar line indented less than the scalar's first line are reported too. Separators are
// ASCII spaces; before a comment (` #`) only printable ASCII is allowed. NUL, U+FFFD, a lone CR,
// U+0085, U+2028, U+2029 and a BOM after the start are refused anywhere: YAML parsers differ on
// which of them end a line.
//
// The `actions-pinned` row of `.aletha/gate.json` runs this file of the judge
// (`$ALETHA_GATE_JUDGE`, #394), Stage 0's check before.
// Usage: node tools/gate/checks/actions-pinned.mjs --root <dir>
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { checkRow, main } from "./tool.mjs";
import { committablePaths, deletedPaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILES = new Set(["action.yml", "action.yaml"]);
const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@ ]+)?@[0-9a-f]{40}$/;
const DOCKER_DIGEST = /^docker:\/\/[^@ ]+@sha256:[0-9a-f]{64}$/;
const FIX = "pin <owner>/<repo>@<40-hex commit sha> # <tag>";
const REWRITE = "quote the whole value or move the text into a block scalar (|)";
const CLOSE_QUOTE = "close it on the same line or move the text into a block scalar (|)";
const AMBIGUOUS_CHARS = /[\0\r\u0085\u2028\u2029\uFEFF\uFFFD]/;
const LINE = /^( *)((?:- +)*)(.*)$/;
const KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*):(?= |$)(.*)$/;
const COMMENT = /^(?: *| +#.*)$/;
const SINGLE_QUOTED = /^'(?:[^']|'')*'/;
const DOUBLE_QUOTED = /^"[^"\\]*"/;
const FLOW_ITEM = String.raw`(?:'(?:[^']|'')*'|"[^"\\]*"|[A-Za-z0-9_][A-Za-z0-9_./-]*)`;
const FLOW_SEQUENCE = new RegExp(String.raw`^\[ *(?:${FLOW_ITEM}(?: *, *${FLOW_ITEM})* *,? *)?\]`);
const BLOCK_HEADER = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?/;
const INDICATOR = /^[-?:,[\]{}#&*!|>'"%@`]/;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;

const NON_ASCII =
  "a tab, control or non-ASCII character outside a comment; use ASCII, or move the text into a block scalar (|)";
const AMBIGUOUS =
  "a NUL, U+FFFD, lone CR, U+0085, U+2028, U+2029 or BOM; YAML parsers disagree on it, remove it";
const SHALLOW_BLOCK_LINE =
  "a block scalar line indented less than its first line; indent it like the first line, or outdent a comment to the key's column";
const CONTINUED_SCALAR =
  "a line indented under a scalar value continues that value; move the value into a block scalar (|)";

/** `{ token }` for a match of the value kind's pattern, else `{ error }`. Pure. */
function tokenOr(match, error) {
  return match ? { token: match[0] } : { error };
}

/** One reader per value kind, keyed by the value's first character. Each returns `tokenOr`'s shape. */
const VALUE_KINDS = new Map([
  ["|", (text) => tokenOr(BLOCK_HEADER.exec(text), null)],
  [">", (text) => tokenOr(BLOCK_HEADER.exec(text), null)],
  [
    "'",
    (text) =>
      tokenOr(
        SINGLE_QUOTED.exec(text),
        `a single-quoted scalar that does not close; ${CLOSE_QUOTE}`,
      ),
  ],
  [
    '"',
    (text) =>
      tokenOr(
        DOUBLE_QUOTED.exec(text),
        /^"[^"]*\\/.test(text)
          ? "a backslash escape in a double-quoted scalar; use single quotes or a block scalar (|)"
          : `a double-quoted scalar that does not close; ${CLOSE_QUOTE}`,
      ),
  ],
  [
    "[",
    (text) =>
      tokenOr(
        FLOW_SEQUENCE.exec(text),
        'a flow sequence other than one line of plain words or quoted scalars; write one "- item" line each',
      ),
  ],
  ["{", () => ({ error: "a flow mapping; write it as a block mapping" })],
]);

/**
 * Parses a value (the text after `key:` or `- `, leading spaces included): `{ value, comment,
 * block }` with `value` null when empty, or `{ error }` naming what to rewrite. Pure.
 */
function parseValue(rest) {
  const text = rest.replace(/^ +/, "");
  if (text === "" || text.startsWith("#")) {
    return { value: null, comment: commentText(text), block: false };
  }
  const read = VALUE_KINDS.get(text[0]);
  if (read) return tokenValue(text, read(text));
  if (INDICATOR.test(text)) {
    return { error: `a value that starts with the YAML indicator "${text[0]}"; ${REWRITE}` };
  }
  return plainValue(text);
}

/** A value read as one token (block scalar header, quoted scalar, flow sequence). Pure. */
function tokenValue(text, { token, error }) {
  if (!token) return { error };
  const after = text.slice(token.length);
  if (/^ *:/.test(after)) return { error: "a quoted key; write the key unquoted" };
  if (!COMMENT.test(after)) return { error: `text after the value; ${REWRITE}` };
  return { value: token, comment: commentText(after), block: /^[|>]/.test(token) };
}

/** A plain scalar up to an optional ` #` comment. Pure. */
function plainValue(text) {
  const end = text.indexOf(" #");
  const value = (end === -1 ? text : text.slice(0, end)).replace(/ +$/, "");
  if (/: /.test(value) || value.endsWith(":")) {
    return { error: `a plain value that contains ": " or ends in ":"; ${REWRITE}` };
  }
  return { value, comment: commentText(text.slice(value.length)), block: false };
}

function commentText(text) {
  const match = /^ *#(.*)$/.exec(text);
  return match ? match[1].trim() || null : null;
}

/** Problems of one `uses:` value (text after the colon), or null when it is pinned. Pure. */
export function usesProblem(rest) {
  const parsed = parseValue(` ${rest}`);
  if (parsed.error) return parsed.error;
  const ref = unquoted(parsed.value ?? "");
  if (ref.startsWith("./") || DOCKER_DIGEST.test(ref)) return null;
  const [first, ...more] = ref.split(" ");
  if (more.length > 0) return `${first} is followed by "${more.join(" ")}", not a comment; ${FIX}`;
  if (!PINNED.test(ref)) return `${ref || "(empty)"} is not pinned to a commit SHA; ${FIX}`;
  if (parsed.comment === null) return `${ref} has no trailing "# <tag>" comment; ${FIX}`;
  return null;
}

/** The value without one pair of enclosing quotes. Pure. */
function unquoted(value) {
  return /^(["'])(.*)\1$/.exec(value)?.[2] ?? value;
}

/**
 * One line outside block scalars: `{ problem, opens, parent }`. `opens` is `block` when the line
 * opens a block scalar and `scalar` when its value is a non-empty scalar, null otherwise; `parent`
 * is the column of the node that holds the value (the key, or the `-` of a sequence entry). In
 * YAML a later line indented deeper than `parent` belongs to that value.
 */
function readLine(line) {
  const [, indent, dashes, rest] = LINE.exec(line);
  const key = KEY.exec(rest);
  const form = lineForm(indent, dashes, rest, key);
  if (form) return form;
  const parent = key ? indent.length + dashes.length : indent.length + dashes.trimEnd().length - 1;
  return valueCheck(key, parseValue(key ? key[2] : rest), parent);
}

/**
 * The line grammar before the value: `{ problem }` for a line that holds no value (blank, comment,
 * document marker, bare `-`) or breaks the grammar, null for a key or sequence entry. Pure.
 */
function lineForm(indent, dashes, rest, key) {
  if (!PRINTABLE_ASCII.test(indent + dashes + codeOf(rest))) return { problem: NON_ASCII };
  if (rest === "" || rest.startsWith("#")) return { problem: null };
  const marker = indent === "" ? /^(?:---|\.\.\.|-)(?: +#.*)?$/ : /^-(?: +#.*)?$/;
  if (dashes === "" && marker.test(rest)) return { problem: null };
  if (!key && dashes === "") return { problem: unkeyedProblem(rest) };
  return null;
}

/** The text before a comment (` #`, or `#` at the start). Pure. */
function codeOf(rest) {
  const commentAt = rest.search(/(?:^| )#/);
  return commentAt === -1 ? rest : rest.slice(0, commentAt);
}

function unkeyedProblem(rest) {
  return /^(?:'(?:[^']|'')*'|"[^"\\]*") *:/.test(rest)
    ? "a quoted key; write the key unquoted"
    : 'a line that is neither "key: value" nor "- value"; write it in one of those forms';
}

/** The value check of a key or sequence entry: `readLine`'s shape. Pure. */
function valueCheck(key, parsed, parent) {
  const opens = parsed.block ? "block" : parsed.value ? "scalar" : null;
  if (key && key[1].toLowerCase() === "uses") {
    if (key[1] !== "uses") return { problem: `a "${key[1]}" key; write it as uses` };
    return { problem: usesProblem(key[2].replace(/^ /, "")), opens, parent };
  }
  if (parsed.error) return { problem: parsed.error };
  return { problem: null, opens, parent };
}

// The state between lines: `block` is the open block scalar `{ parent, content }` (content:
// indentation of its first line), `scalar` the column of the node whose scalar value the next
// deeper line would continue. Each handler takes `{ text, indent }` and the state and returns
// `{ state, problem }`; the first entry whose predicate holds handles the line.
const NO_VALUE = { block: null, scalar: null };
const LINE_STATES = [
  [({ text }) => AMBIGUOUS_CHARS.test(text), () => ({ state: NO_VALUE, problem: AMBIGUOUS })],
  [
    ({ text, indent }, { block }) => block !== null && (/^ *$/.test(text) || indent > block.parent),
    blockScalarLine,
  ],
  // A blank or comment line does not end the value: a deeper line after it still continues it.
  [({ text }, { scalar }) => scalar !== null && /^ *(?:#|$)/.test(text), keepState],
  [({ indent }, { scalar }) => scalar !== null && indent > scalar, continuedScalarLine],
  [() => true, structureLine],
];

function keepState(line, state) {
  return { state, problem: null };
}

function blockScalarLine({ text, indent }, state) {
  if (/^ *$/.test(text)) return { state, problem: null };
  const content = state.block.content ?? indent;
  return {
    state: { ...state, block: { ...state.block, content } },
    problem: indent < content ? SHALLOW_BLOCK_LINE : null,
  };
}

function continuedScalarLine(line, state) {
  return { state, problem: CONTINUED_SCALAR };
}

function structureLine({ text }) {
  const { problem, opens, parent } = readLine(text);
  return {
    state: {
      block: opens === "block" ? { parent, content: null } : null,
      scalar: opens === "scalar" ? parent : null,
    },
    problem,
  };
}

/** Problems in one workflow or action file's text, as `<path>:<line>: <problem>`. Pure. */
export function workflowProblems(path, text) {
  const problems = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let state = NO_VALUE;
  for (let i = 0; i < lines.length; i++) {
    const line = { text: lines[i], indent: /^ */.exec(lines[i])[0].length };
    const [, handle] = LINE_STATES.find(([applies]) => applies(line, state));
    const step = handle(line, state);
    if (step.problem) problems.push(`${path}:${i + 1}: ${step.problem}`);
    state = step.state;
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

if (import.meta.main) main("actions-pinned.mjs", checkRow(check));
