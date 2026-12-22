/** JSON with the line of every value, which `JSON.parse` does not tell: for findings at their line. */

/** A parsed value and the 1-based line each value starts at, keyed by `linePath`. */
export interface LocatedJson {
  readonly value: unknown;
  readonly lines: ReadonlyMap<string, number>;
}

/** Text that is no JSON, or a repeated key: what is wrong and its line. */
export class LocatedJsonError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(message);
    this.name = "LocatedJsonError";
    this.line = line;
  }
}

/** The key of the value at `path` in `LocatedJson.lines`. */
export function linePath(path: readonly PropertyKey[]): string {
  return JSON.stringify(path.map(String));
}

const TOKEN =
  /[{}[\],:]|"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

/** Nesting past this is refused: a model has four levels, and each level is a call. */
const MAX_DEPTH = 16;

interface Token {
  readonly text: string;
  readonly line: number;
}

/** The tokens of `text`, whose first line is line `firstLine`; an empty `text` marks the end. */
function tokens(text: string, firstLine: number): Token[] {
  const found: Token[] = [];
  let line = firstLine;
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (/[ \t\r\n]/.test(char)) {
      if (char === "\n") line += 1;
      at += 1;
      continue;
    }
    TOKEN.lastIndex = at;
    const token = TOKEN.exec(text)?.[0];
    if (token === undefined) {
      const rest = text.slice(at).split("\n", 1)[0]?.trim() ?? "";
      throw new LocatedJsonError(`is not JSON: unexpected ${JSON.stringify(rest)}`, line);
    }
    found.push({ text: token, line });
    at += token.length;
  }
  found.push({ text: "", line });
  return found;
}

class Reader {
  readonly lines = new Map<string, number>();
  readonly #tokens: readonly Token[];
  #at = 0;

  constructor(read: readonly Token[]) {
    this.#tokens = read;
  }

  #take(): Token {
    const token = this.#tokens[this.#at] ?? { text: "", line: 1 };
    this.#at += 1;
    return token;
  }

  #fail({ text, line }: Token, expected: string): never {
    const found = text === "" ? "the end of the block" : text;
    throw new LocatedJsonError(`is not JSON: expected ${expected}, found ${found}`, line);
  }

  /** The items up to `close`, each read by `item`; a trailing comma is refused. */
  #items(close: string, item: (first: Token) => void): void {
    let token = this.#take();
    if (token.text === close) return;
    for (;;) {
      item(token);
      token = this.#take();
      if (token.text === close) return;
      if (token.text !== ",") this.#fail(token, `"," or "${close}"`);
      token = this.#take();
    }
  }

  #value(token: Token, path: readonly string[]): unknown {
    this.lines.set(linePath(path), token.line);
    if (path.length > MAX_DEPTH) throw new LocatedJsonError("is nested too deeply", token.line);
    if (token.text === "[") {
      const list: unknown[] = [];
      this.#items("]", (first) => {
        list.push(this.#value(first, [...path, String(list.length)]));
      });
      return list;
    }
    if (token.text === "{") return this.#object(path);
    if (/^["\-\dtfn]/.test(token.text)) return JSON.parse(token.text) as unknown;
    return this.#fail(token, "a value");
  }

  #object(path: readonly string[]): unknown {
    const entries = new Map<string, unknown>();
    this.#items("}", (first) => {
      if (!first.text.startsWith('"')) this.#fail(first, "a key in double quotes");
      const key = JSON.parse(first.text) as string;
      if (entries.has(key)) {
        throw new LocatedJsonError(`has the key ${first.text} twice in one object`, first.line);
      }
      const colon = this.#take();
      if (colon.text !== ":") this.#fail(colon, '":"');
      entries.set(key, this.#value(this.#take(), [...path, key]));
    });
    return Object.fromEntries(entries);
  }

  read(): unknown {
    const value = this.#value(this.#take(), []);
    const end = this.#take();
    if (end.text !== "") this.#fail(end, "the end of the block");
    return value;
  }
}

/** Parses `text`, whose first line is line `firstLine`; throws a `LocatedJsonError`. */
export function parseLocatedJson(text: string, firstLine: number): LocatedJson {
  const reader = new Reader(tokens(text, firstLine));
  return { value: reader.read(), lines: reader.lines };
}
