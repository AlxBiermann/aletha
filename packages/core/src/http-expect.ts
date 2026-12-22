/**
 * What `aletha drive http` decides without IO: JSON pointers (RFC 6901), the `--expect-…` and
 * `--save` options, the `%{name}` placeholders, and the one line per expectation that failed.
 */

/** A name `--save` may give a value: what `%{name}` can hold. */
const SAVED_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,62}$/;
const PLACEHOLDER = /%\{([^{}]*)\}/g;
/** The characters of a value a failure line shows. */
const SHOWN_CHARS = 200;

/** The unescaped reference tokens of a JSON pointer; null when `text` is none. */
export function parseJsonPointer(text: string): string[] | null {
  if (text === "") return [];
  if (!text.startsWith("/") || /~(?![01])/.test(text)) return null;
  return text
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** The member of `value` a pointer token names; undefined when there is none. */
function member(value: unknown, token: string): unknown {
  if (Array.isArray(value)) {
    return /^(?:0|[1-9]\d*)$/.test(token) ? (value as unknown[])[Number(token)] : undefined;
  }
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, token)) return undefined;
  return (value as Record<string, unknown>)[token];
}

/** The value at `pointer` of a JSON document; undefined (which no JSON value is) when absent. */
export function readJsonPointer(document: unknown, pointer: readonly string[]): unknown {
  return pointer.reduce(member, document);
}

/** Whether two JSON values are equal; the order of an object's members does not count. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && jsonEqual(member(a, key), member(b, key)))
  );
}

/** A JSON value on one line, cut to `SHOWN_CHARS`; `nothing` for an absent one. */
export function showJson(value: unknown): string {
  if (value === undefined) return "nothing";
  const text = JSON.stringify(value);
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

/** An option's value, or the one-line reason it is refused. */
export type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** `text` as JSON, or undefined when it is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** One `--expect-json <pointer>=<json>`. */
export interface JsonExpectation {
  readonly pointer: string;
  readonly expected: unknown;
}

/**
 * Reads `<pointer>=<json>`. The pointer ends at the first `=` the rest of which is JSON, so a
 * member whose name holds a `=` can be named too.
 */
export function parseJsonExpectation(text: string): Parsed<JsonExpectation> {
  const form = `takes <pointer>=<json>, e.g. /title="Buy milk", got ${showJson(text)}`;
  for (let at = text.indexOf("="); at !== -1; at = text.indexOf("=", at + 1)) {
    const expected = parseJson(text.slice(at + 1));
    if (expected === undefined) continue;
    const pointer = text.slice(0, at);
    if (parseJsonPointer(pointer) !== null) return { ok: true, value: { pointer, expected } };
    return { ok: false, reason: `${showJson(pointer)} is no JSON pointer; ${form}` };
  }
  return { ok: false, reason: form };
}

/** One `--save <name>=<pointer>` or `--save-secret <name>=<pointer>`. */
export interface SaveRequest {
  readonly name: string;
  readonly pointer: string;
}

/** Reads `<name>=<pointer>`. */
export function parseSave(text: string): Parsed<SaveRequest> {
  const at = text.indexOf("=");
  const name = text.slice(0, Math.max(at, 0));
  const pointer = text.slice(at + 1);
  if (SAVED_NAME.test(name) && parseJsonPointer(pointer) !== null) {
    return { ok: true, value: { name, pointer } };
  }
  return {
    ok: false,
    reason: `takes <name>=<pointer>, e.g. id=/id, with a name of letters, digits, "-" and "_", got ${showJson(text)}`,
  };
}

/** Where a saved value is put: it is escaped so that it stays one value there. */
export type FillPlace = "url" | "header" | "json" | "text";

function escaped(value: unknown, place: FillPlace): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (place === "url") return encodeURIComponent(text);
  return place === "json" && typeof value === "string" ? JSON.stringify(value).slice(1, -1) : text;
}

/** `text` with each `%{name}` replaced by the saved value of that name. */
export function fillSaved(
  text: string,
  saved: ReadonlyMap<string, unknown>,
  place: FillPlace,
): Parsed<string> {
  const missing = [...text.matchAll(PLACEHOLDER)]
    .map(([, name = ""]) => name)
    .find((name) => !saved.has(name));
  if (missing !== undefined) {
    const names = [...saved.keys()].sort().join(", ");
    return {
      ok: false,
      reason: `%{${missing}} is not saved in this session; saved: ${names === "" ? "nothing" : names}`,
    };
  }
  const value = text.replace(PLACEHOLDER, (_, name: string) => escaped(saved.get(name), place));
  return { ok: true, value };
}

/** An answer as the expectations read it; `json` is undefined when the body is not JSON. */
export interface HttpAnswer {
  readonly status: number;
  /** Header names in lower case; a repeated header is joined with `, `. */
  readonly headers: ReadonlyMap<string, string>;
  readonly json: unknown;
}

/** What a call expects of the answer. */
export interface HttpExpectations {
  readonly status: number | undefined;
  /** Header name in lower case and the exact value. */
  readonly headers: readonly (readonly [string, string])[];
  readonly json: readonly JsonExpectation[];
}

/** The members of a JSON body that differ from what `--expect-json` names. */
function jsonProblems(body: unknown, expected: readonly JsonExpectation[]): string[] {
  if (expected.length === 0) return [];
  if (body === undefined) return ["the body is not JSON, so no --expect-json can hold"];
  return expected.flatMap(({ pointer, expected: value }) => {
    const got = readJsonPointer(body, parseJsonPointer(pointer) ?? []);
    if (jsonEqual(got, value)) return [];
    const at = pointer === "" ? "the whole body" : pointer;
    return [`${at}: expected ${showJson(value)}, got ${showJson(got)}`];
  });
}

/** One line per expectation the answer does not meet: what was read, expected, got. */
export function httpProblems(answer: HttpAnswer, expected: HttpExpectations): string[] {
  const problems: string[] = [];
  if (expected.status !== undefined && expected.status !== answer.status) {
    problems.push(`status: expected ${String(expected.status)}, got ${String(answer.status)}`);
  }
  for (const [name, value] of expected.headers) {
    const got = answer.headers.get(name);
    if (got !== value) {
      problems.push(`header ${name}: expected ${showJson(value)}, got ${showJson(got)}`);
    }
  }
  return [...problems, ...jsonProblems(answer.json, expected.json)];
}
