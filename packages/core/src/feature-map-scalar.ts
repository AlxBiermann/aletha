// One scalar of the frontmatter subset `feature-map.ts` reads. A whole quoted value, which
// whitespace and a `#` comment may follow, or a plain value that starts with no YAML indicator
// (Stage 0's reader reads the same subset: `tools/gate/checks/skills.mjs`, pinned by
// `fixtures/skills/cases/`).
const SINGLE_QUOTED = /^'((?:[^']|'')*)'(\s+#.*)?$/;
const DOUBLE_QUOTED = /^"((?:[^"\\]|\\.)*)"(\s+#.*)?$/;
const QUOTE_UNCLOSED = "a quoted value must end with its closing quote, or a ` # comment` after it";
const BAD_ESCAPE =
  "a double-quoted value may hold no control character and only the escapes JSON knows";
const FLOW_COMMENT = "a ` # comment` inside a flow list hides its closing `]`";
// Flow collections, anchors, aliases, tags, directives, reserved characters, block scalar and
// block indicators: the characters Stage 0 refuses at a value's start. `feature-map.ts` reads a
// top-level key's block-scalar header (`>`, `|-`) and, unless turned off, a flow list (`[a, b]`)
// before a value gets here.
const INDICATOR = /^(?:[[\]{},&*!%@`|>]|[-?:](?:\s|$))/;

const PLAIN_COMMENT = /(^|\s+)#.*$/;

/**
 * A plain value without its ` # comment` (a value that is only a comment is empty), or
 * `{ error }` when it starts with an indicator or, inside a flow list, holds a comment.
 */
function parsePlain(value: string, inFlow: boolean): { value: string } | { error: string } {
  if (INDICATOR.test(value)) {
    const indicator = value[0] ?? "";
    return {
      error: `a value starting with "${indicator}"; quote it: this reader takes no YAML syntax that starts with "${indicator}"`,
    };
  }
  if (inFlow && PLAIN_COMMENT.test(value)) return { error: FLOW_COMMENT };
  return { value: value.replace(PLAIN_COMMENT, "") };
}

/** Decode the quoted string without exposing the JSON parser's text in a finding. */
function decodeDoubleQuoted(quoted: string): { value: string } | { error: string } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(quoted);
  } catch (error) {
    if (error instanceof SyntaxError) return { error: BAD_ESCAPE };
    throw error;
  }
  return { value: String(decoded) };
}

/**
 * A scalar as written: a plain value without its ` # comment`, a single-quoted value (`''` is a
 * quote) or a double-quoted value (the escapes JSON knows), either quoted one followed by nothing
 * or, outside a flow list, by a ` # comment`. A quoted value with anything else after it, a plain
 * value that starts with a YAML indicator, and a comment inside a flow list, is `{ error }`.
 */
export function parseScalar(raw: string, inFlow: boolean): { value: string } | { error: string } {
  const value = raw.trim();
  const quote = value[0];
  if (quote !== "'" && quote !== '"') return parsePlain(value, inFlow);
  const match = (quote === "'" ? SINGLE_QUOTED : DOUBLE_QUOTED).exec(value);
  if (match === null) return { error: QUOTE_UNCLOSED };
  if (inFlow && match[2] !== undefined) return { error: FLOW_COMMENT };
  const text = match[1] ?? "";
  if (quote === "'") return { value: text.replaceAll("''", "'") };
  return decodeDoubleQuoted(`"${text}"`);
}
