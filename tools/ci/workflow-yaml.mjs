// A reader for the YAML subset `gate:actions-pinned` keeps every workflow in (docs/architecture.md,
// "Gate architecture"): block mappings and sequences by indentation, block scalars (`|`, `>`),
// single- and double-quoted scalars without escapes, one-line flow sequences, plain scalars, and
// `#` comments. No anchors, tags, flow mappings or multi-line plain scalars. Every scalar stays a
// string; an empty value is null. For the workflow tests, which need no YAML dependency: a new
// workflow test reads its file through `parseWorkflowYaml` (tools/ci/workflows.test.mjs);
// tools/ci/metrics-workflow.test.mjs predates it and keeps its line helpers.

const indentOf = (line) => /^ */.exec(line)[0].length;
const isCode = (line) => line.trim() !== "" && !line.trimStart().startsWith("#");
const KEY = /^((?:'[^']*'|"[^"]*"|[^\s'"#:][^:]*?)):(?: +(.*))?$/;

/** The workflow text as plain objects, arrays, strings and nulls. */
export function parseWorkflowYaml(text) {
  const state = { lines: text.replace(/\r\n/g, "\n").split("\n"), i: 0 };
  const value = parseBlock(state, -1);
  const rest = nextCode(state);
  if (rest !== -1) throw new Error(`line ${rest + 1}: unexpected ${state.lines[rest].trim()}`);
  return value ?? {};
}

/** Index of the next code line from `state.i` (moving `state.i` there), or -1. */
function nextCode(state) {
  while (state.i < state.lines.length && !isCode(state.lines[state.i])) state.i++;
  return state.i < state.lines.length ? state.i : -1;
}

/** The node whose lines are indented deeper than `parent`, or null when there is none. */
function parseBlock(state, parent) {
  const at = nextCode(state);
  if (at === -1 || indentOf(state.lines[at]) <= parent) return null;
  const own = indentOf(state.lines[at]);
  return isItem(state.lines[at].trim()) ? parseSequence(state, own) : parseMapping(state, own);
}

const isItem = (trimmed) => trimmed === "-" || trimmed.startsWith("- ");

function parseMapping(state, own) {
  const mapping = {};
  for (let at = nextCode(state); at !== -1; at = nextCode(state)) {
    const line = state.lines[at];
    if (indentOf(line) < own || isItem(line.trim())) break;
    if (indentOf(line) > own) throw new Error(`line ${at + 1}: unexpected indentation`);
    const match = KEY.exec(line.trim());
    if (!match) throw new Error(`line ${at + 1}: not a key: ${line.trim()}`);
    state.i = at + 1;
    mapping[unquote(match[1])] = parseValue(state, match[2] ?? "", own);
  }
  return mapping;
}

function parseSequence(state, own) {
  const items = [];
  for (let at = nextCode(state); at !== -1; at = nextCode(state)) {
    const line = state.lines[at];
    if (indentOf(line) !== own || !isItem(line.trim())) break;
    const content = line.trim().slice(1).trimStart();
    if (KEY.test(content) && !/^['"]/.test(content)) {
      // `- key: value` opens a mapping whose keys sit two columns right of the dash.
      state.lines[at] = `${" ".repeat(own + 2)}${content}`;
      items.push(parseMapping(state, own + 2));
    } else {
      state.i = at + 1;
      items.push(content === "" ? parseBlock(state, own) : scalar(content));
    }
  }
  return items;
}

function parseValue(state, raw, own) {
  const value = stripComment(raw);
  if (value === "") return parseBlock(state, own);
  if (/^[|>][-+]?$/.test(value)) return blockScalar(state, own, value);
  return scalar(value);
}

/** The lines of a block scalar under a key at indent `own`, its indent removed. */
function blockScalar(state, own, header) {
  const body = [];
  while (state.i < state.lines.length) {
    const line = state.lines[state.i];
    if (line.trim() !== "" && indentOf(line) <= own) break;
    body.push(line);
    state.i++;
  }
  while (body.length && body.at(-1).trim() === "") body.pop();
  const first = body.find((l) => l.trim() !== "");
  const cut = first === undefined ? 0 : indentOf(first);
  const lines = body.map((l) => l.slice(cut));
  const text = header.startsWith(">") ? lines.join(" ") : lines.join("\n");
  return header.endsWith("-") ? text : `${text}\n`;
}

/** `raw` without a trailing ` # comment` outside quotes. */
function stripComment(raw) {
  const quoted = /^('(?:[^']|'')*'|"[^"]*")/.exec(raw);
  if (quoted) return quoted[1];
  return raw.replace(/(^| +)#.*$/, "").trim();
}

function scalar(raw) {
  const value = stripComment(raw);
  if (value === "" || value === "~" || value === "null") return null;
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner === "" ? [] : splitFlow(inner).map((part) => unquote(part.trim()));
  }
  return unquote(value);
}

/** The items of a one-line flow sequence's inside, split at commas outside quotes. */
function splitFlow(inner) {
  return inner.match(/(?:'(?:[^']|'')*'|"[^"]*"|[^,'"])+/g) ?? [];
}

function unquote(value) {
  if (/^'.*'$/s.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  if (/^".*"$/s.test(value)) return value.slice(1, -1);
  return value;
}
