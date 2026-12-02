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

/**
 * Parses a value (the text after `key:` or `- `, leading spaces included): `{ value, comment,
 * block }` with `value` null when empty, or `{ error }` naming what to rewrite. Pure.
 */
function parseValue(rest) {
  const text = rest.replace(/^ +/, "");
  if (text === "" || text.startsWith("#")) {
    return { value: null, comment: commentText(text), block: false };
  }
  let token;
  if (text.startsWith("'")) {
    token = SINGLE_QUOTED.exec(text)?.[0];
    if (!token) return { error: `a single-quoted scalar that does not close; ${CLOSE_QUOTE}` };
  } else if (text.startsWith('"')) {
    token = DOUBLE_QUOTED.exec(text)?.[0];
    if (!token) {
      return {
        error: /^"[^"]*\\/.test(text)
          ? "a backslash escape in a double-quoted scalar; use single quotes or a block scalar (|)"
          : `a double-quoted scalar that does not close; ${CLOSE_QUOTE}`,
      };
    }
  } else if (text.startsWith("[")) {
    token = FLOW_SEQUENCE.exec(text)?.[0];
    if (!token) {
      return {
        error:
          'a flow sequence other than one line of plain words or quoted scalars; write one "- item" line each',
      };
    }
  } else if (text.startsWith("{")) {
    return { error: "a flow mapping; write it as a block mapping" };
  } else if (/^[|>]/.test(text)) {
    token = BLOCK_HEADER.exec(text)[0];
  } else if (INDICATOR.test(text)) {
    return { error: `a value that starts with the YAML indicator "${text[0]}"; ${REWRITE}` };
  } else {
    const end = text.indexOf(" #");
    const value = (end === -1 ? text : text.slice(0, end)).replace(/ +$/, "");
    if (/: /.test(value) || value.endsWith(":")) {
      return { error: `a plain value that contains ": " or ends in ":"; ${REWRITE}` };
    }
    return { value, comment: commentText(text.slice(value.length)), block: false };
  }
  const after = text.slice(token.length);
  if (/^ *:/.test(after)) return { error: "a quoted key; write the key unquoted" };
  if (!COMMENT.test(after)) return { error: `text after the value; ${REWRITE}` };
  return { value: token, comment: commentText(after), block: /^[|>]/.test(token) };
}

function commentText(text) {
  const match = /^ *#(.*)$/.exec(text);
  return match ? match[1].trim() || null : null;
}

/** Problems of one `uses:` value (text after the colon), or null when it is pinned. Pure. */
export function usesProblem(rest) {
  const parsed = parseValue(` ${rest}`);
  if (parsed.error) return parsed.error;
  const quoted = /^(["'])(.*)\1$/.exec(parsed.value ?? "");
  const ref = quoted ? quoted[2] : (parsed.value ?? "");
  if (ref.startsWith("./")) return null;
  if (DOCKER_DIGEST.test(ref)) return null;
  const [first, ...more] = ref.split(" ");
  if (more.length > 0) return `${first} is followed by "${more.join(" ")}", not a comment; ${FIX}`;
  if (!PINNED.test(ref)) return `${ref || "(empty)"} is not pinned to a commit SHA; ${FIX}`;
  if (parsed.comment === null) return `${ref} has no trailing "# <tag>" comment; ${FIX}`;
  return null;
}

/**
 * One line outside block scalars: `{ problem, opens, parent }`. `opens` is `block` when the line
 * opens a block scalar and `scalar` when its value is a non-empty scalar, null otherwise; `parent`
 * is the column of the node that holds the value (the key, or the `-` of a sequence entry). In
 * YAML a later line indented deeper than `parent` belongs to that value.
 */
function readLine(line) {
  const [, indent, dashes, rest] = LINE.exec(line);
  const commentAt = rest.search(/(?:^| )#/);
  const code = commentAt === -1 ? rest : rest.slice(0, commentAt);
  if (!PRINTABLE_ASCII.test(indent + dashes + code)) {
    return {
      problem:
        "a tab, control or non-ASCII character outside a comment; use ASCII, or move the text into a block scalar (|)",
    };
  }
  if (rest === "" || rest.startsWith("#")) return { problem: null };
  const marker = indent === "" ? /^(?:---|\.\.\.|-)(?: +#.*)?$/ : /^-(?: +#.*)?$/;
  if (dashes === "" && marker.test(rest)) return { problem: null };
  const key = KEY.exec(rest);
  if (!key && dashes === "") {
    return {
      problem: /^(?:'(?:[^']|'')*'|"[^"\\]*") *:/.test(rest)
        ? "a quoted key; write the key unquoted"
        : 'a line that is neither "key: value" nor "- value"; write it in one of those forms',
    };
  }
  const parent = key ? indent.length + dashes.length : indent.length + dashes.trimEnd().length - 1;
  const parsed = parseValue(key ? key[2] : rest);
  const opens = parsed.block ? "block" : parsed.value ? "scalar" : null;
  if (key && key[1].toLowerCase() === "uses") {
    if (key[1] !== "uses") return { problem: `a "${key[1]}" key; write it as uses` };
    return { problem: usesProblem(key[2].replace(/^ /, "")), opens, parent };
  }
  if (parsed.error) return { problem: parsed.error };
  return { problem: null, opens, parent };
}

/** Problems in one workflow or action file's text, as `<path>:<line>: <problem>`. Pure. */
export function workflowProblems(path, text) {
  const problems = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  // The open block scalar `{ parent, content }` (content: indentation of its first line), or the
  // column of the node whose scalar value the next deeper line would continue.
  let block = null;
  let scalar = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const where = `${path}:${i + 1}`;
    if (AMBIGUOUS_CHARS.test(line)) {
      problems.push(
        `${where}: a NUL, U+FFFD, lone CR, U+0085, U+2028, U+2029 or BOM; YAML parsers disagree on it, remove it`,
      );
      block = null;
      scalar = null;
      continue;
    }
    const indent = /^ */.exec(line)[0].length;
    if (block !== null) {
      if (/^ *$/.test(line)) continue;
      if (indent > block.parent) {
        block.content ??= indent;
        if (indent < block.content) {
          problems.push(
            `${where}: a block scalar line indented less than its first line; indent it like the first line, or outdent a comment to the key's column`,
          );
        }
        continue;
      }
      block = null;
    }
    // A blank or comment line does not end the value: a deeper line after it still continues it.
    if (scalar !== null && /^ *(?:#|$)/.test(line)) continue;
    if (scalar !== null && indent > scalar) {
      problems.push(
        `${where}: a line indented under a scalar value continues that value; move the value into a block scalar (|)`,
      );
      continue;
    }
    const { problem, opens, parent } = readLine(line);
    if (problem) problems.push(`${where}: ${problem}`);
    block = opens === "block" ? { parent, content: null } : null;
    scalar = opens === "scalar" ? parent : null;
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
