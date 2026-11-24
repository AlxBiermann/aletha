// GitHub Actions expressions as data, for the workflow tests: the subset this repo's workflows use
// (literals, context paths, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, parentheses and
// function calls), with GitHub's semantics: `&&` and `||` return an operand, comparisons are loose
// (a type mismatch compares numbers) and ignore the case of strings, a missing property is null.
// https://docs.github.com/en/actions/reference/workflows-and-actions/expressions

const TOKEN =
  /\s*(?:('(?:[^']|'')*')|(-?\d+(?:\.\d+)?(?![\w-]))|([A-Za-z_][\w-]*)|(==|!=|<=|>=|&&|\|\||[!<>().,[\]]))/y;

/** The tokens of `source`: `{ kind: "string"|"number"|"name"|"op", value }`. */
export function tokenize(source) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const start = TOKEN.lastIndex;
    if (/^\s*$/.test(source.slice(start))) break;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`expression: cannot read ${JSON.stringify(source.slice(start))}`);
    tokens.push(tokenOf(match));
  }
  return tokens;
}

function tokenOf(match) {
  if (match[1] !== undefined)
    return { kind: "string", value: match[1].slice(1, -1).replace(/''/g, "'") };
  if (match[2] !== undefined) return { kind: "number", value: Number(match[2]) };
  if (match[3] !== undefined) return { kind: "name", value: match[3] };
  return { kind: "op", value: match[4] };
}

/** The parse tree of `source` (an `if:` value or the inside of `${{ }}`). */
export function parseExpression(source) {
  const state = { tokens: tokenize(source), at: 0 };
  const tree = parseBinary(state, 0);
  if (state.at !== state.tokens.length) {
    throw new Error(`expression: unexpected ${state.tokens[state.at].value} in ${source}`);
  }
  return tree;
}

const LEVELS = [["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="]];
const peek = (state) => state.tokens[state.at];
const isOp = (token, ops) => token?.kind === "op" && ops.includes(token.value);

function expect(state, op) {
  if (!isOp(peek(state), [op])) throw new Error(`expression: expected ${op}`);
  state.at++;
}

function parseBinary(state, level) {
  if (level === LEVELS.length) return parseUnary(state);
  let left = parseBinary(state, level + 1);
  while (isOp(peek(state), LEVELS[level])) {
    const op = state.tokens[state.at++].value;
    left = { type: "binary", op, left, right: parseBinary(state, level + 1) };
  }
  return left;
}

function parseUnary(state) {
  if (isOp(peek(state), ["!"])) {
    state.at++;
    return { type: "not", operand: parseUnary(state) };
  }
  return parsePostfix(state, parsePrimary(state));
}

function parsePrimary(state) {
  const token = state.tokens[state.at++];
  if (token === undefined) throw new Error("expression: unexpected end");
  if (token.kind === "string" || token.kind === "number")
    return { type: "literal", value: token.value };
  if (isOp(token, ["("])) {
    const inner = parseBinary(state, 0);
    expect(state, ")");
    return inner;
  }
  if (token.kind !== "name") throw new Error(`expression: unexpected ${token.value}`);
  const literal = { true: true, false: false, null: null }[token.value];
  if (literal !== undefined) return { type: "literal", value: literal };
  if (isOp(peek(state), ["("])) return { type: "call", name: token.value, args: parseArgs(state) };
  return { type: "context", name: token.value };
}

function parseArgs(state) {
  expect(state, "(");
  const args = [];
  while (!isOp(peek(state), [")"])) {
    if (args.length) expect(state, ",");
    args.push(parseBinary(state, 0));
  }
  expect(state, ")");
  return args;
}

function parsePostfix(state, node) {
  let tree = node;
  for (;;) {
    if (isOp(peek(state), ["."])) {
      state.at++;
      const name = state.tokens[state.at++];
      if (name?.kind !== "name") throw new Error("expression: expected a property name");
      tree = { type: "property", object: tree, key: { type: "literal", value: name.value } };
    } else if (isOp(peek(state), ["["])) {
      state.at++;
      const key = parseBinary(state, 0);
      expect(state, "]");
      tree = { type: "property", object: tree, key };
    } else {
      return tree;
    }
  }
}

/** Whether GitHub treats `value` as true. */
export const truthy = (value) =>
  !(
    value === null ||
    value === undefined ||
    value === false ||
    value === "" ||
    value === 0 ||
    Number.isNaN(value)
  );

function toNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") return value.trim() === "" ? 0 : Number(value);
  return Number.NaN;
}

function compare(op, a, b) {
  if (typeof a === "string" && typeof b === "string") {
    const [x, y] = [a.toLowerCase(), b.toLowerCase()];
    return { "==": x === y, "!=": x !== y, "<": x < y, "<=": x <= y, ">": x > y, ">=": x >= y }[op];
  }
  const sameObject = typeof a === "object" && a !== null && a === b;
  if (sameObject) return op === "==" || op === "<=" || op === ">=";
  const [x, y] = [toNumber(a), toNumber(b)];
  return { "==": x === y, "!=": x !== y, "<": x < y, "<=": x <= y, ">": x > y, ">=": x >= y }[op];
}

const BUILTINS = {
  startswith: (s, p) =>
    String(s ?? "")
      .toLowerCase()
      .startsWith(String(p ?? "").toLowerCase()),
  endswith: (s, p) =>
    String(s ?? "")
      .toLowerCase()
      .endsWith(String(p ?? "").toLowerCase()),
  contains: (s, p) =>
    Array.isArray(s)
      ? s.some((item) => compare("==", item, p))
      : String(s ?? "")
          .toLowerCase()
          .includes(String(p ?? "").toLowerCase()),
  fromjson: (s) => JSON.parse(String(s)),
  tojson: (v) => JSON.stringify(v, null, 2),
};

/**
 * The value of `source` in `context` (`{ github, needs, steps, matrix, … }`); `functions` adds
 * or replaces functions by lower-case name, such as the status functions `success`, `failure`,
 * `always` and `cancelled`, which only the caller can answer.
 */
export function evaluate(source, context, functions = {}) {
  return evalNode(parseExpression(source), context, { ...BUILTINS, ...functions });
}

function evalNode(node, context, functions) {
  switch (node.type) {
    case "literal":
      return node.value;
    case "context":
      return context[node.name] ?? null;
    case "property": {
      const object = evalNode(node.object, context, functions);
      const key = evalNode(node.key, context, functions);
      return typeof object === "object" && object !== null ? (object[key] ?? null) : null;
    }
    case "not":
      return !truthy(evalNode(node.operand, context, functions));
    case "call":
      return callNode(node, context, functions);
    default:
      return evalBinary(node, context, functions);
  }
}

function callNode(node, context, functions) {
  const fn = functions[node.name.toLowerCase()];
  if (fn === undefined) throw new Error(`expression: unknown function ${node.name}()`);
  return fn(...node.args.map((arg) => evalNode(arg, context, functions)));
}

function evalBinary(node, context, functions) {
  const left = evalNode(node.left, context, functions);
  if (node.op === "&&") return truthy(left) ? evalNode(node.right, context, functions) : left;
  if (node.op === "||") return truthy(left) ? left : evalNode(node.right, context, functions);
  return compare(node.op, left, evalNode(node.right, context, functions));
}

/** The inside of a `${{ … }}` that is the whole of `value`, else `value` (an `if:` may be either). */
export function unwrap(value) {
  const match = /^\$\{\{([\s\S]*)\}\}$/.exec(value.trim());
  return match ? match[1].trim() : value;
}

/** Every `${{ … }}` inside `text`, as the source between the braces. */
export const templates = (text) =>
  [...text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1].trim());

/** `text` with each `${{ … }}` replaced by its value as a string (null as ""). */
export function interpolate(text, context, functions = {}) {
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source) => {
    const value = evaluate(source, context, functions);
    if (value === null) return "";
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}
