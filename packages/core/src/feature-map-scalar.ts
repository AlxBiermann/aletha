// One scalar of the frontmatter subset `feature-map.ts` reads. A whole quoted value, which
// whitespace and a `#` comment may follow (Stage 0's reader reads the same subset:
// `tools/gate/checks/skills.mjs`, pinned by `fixtures/skills/cases/`).
const SINGLE_QUOTED = /^'((?:[^']|'')*)'(\s+#.*)?$/;
const DOUBLE_QUOTED = /^"((?:[^"\\]|\\.)*)"(\s+#.*)?$/;
const QUOTE_UNCLOSED = "a quoted value must end with its closing quote, or a ` # comment` after it";
const BAD_ESCAPE =
  "a double-quoted value may hold no control character and only the escapes JSON knows";
const FLOW_COMMENT = "a ` # comment` inside a flow list hides its closing `]`";

/**
 * A scalar as written: a plain value without its ` # comment`, a single-quoted value (`''` is a
 * quote) or a double-quoted value (the escapes JSON knows), either quoted one followed by nothing
 * or, outside a flow list, by a ` # comment`. Anything else that starts with a quote is `{ error }`.
 */
export function parseScalar(raw: string, inFlow: boolean): { value: string } | { error: string } {
  const value = raw.trim();
  const quote = value[0];
  if (quote !== "'" && quote !== '"') return { value: value.replace(/\s+#.*$/, "") };
  const match = (quote === "'" ? SINGLE_QUOTED : DOUBLE_QUOTED).exec(value);
  if (match === null) return { error: QUOTE_UNCLOSED };
  if (inFlow && match[2] !== undefined) return { error: FLOW_COMMENT };
  const text = match[1] ?? "";
  if (quote === "'") return { value: text.replaceAll("''", "'") };
  try {
    return { value: String(JSON.parse(`"${text}"`)) };
  } catch {
    return { error: BAD_ESCAPE };
  }
}
