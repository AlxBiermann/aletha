import type { CountChange } from "@trellis/core";

/** At most this many messages are printed under one offender line. */
const MESSAGE_CAP = 5;

const ESC = "\u001b";
/** An ANSI escape sequence: ESC `[`, parameter and intermediate bytes, a final byte. */
const ANSI_SEQUENCE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");
/** A run of line breaks (CR, LF, U+2028, U+2029) with the whitespace around it. */
const LINE_BREAK = /\s*[\n\r\p{Zl}\p{Zp}]+\s*/gu;
/** A control character other than a tab. */
const CONTROL = /[^\P{Cc}\t]/gu;

/** One ESLint message of a rule in a file, as `eslint -f json` reports it. */
interface RuleMessage {
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  readonly message: string;
}

/** Repo-relative file → rule id → its messages in ESLint's order. */
export type MessageIndex = ReadonlyMap<string, ReadonlyMap<string, readonly RuleMessage[]>>;

/** Groups the messages with a rule id by file and rule; a file listed twice adds up. */
export function indexMessages(
  results: readonly {
    readonly file: string;
    readonly messages: readonly (RuleMessage & { readonly ruleId: string | null })[];
  }[],
): MessageIndex {
  const index = new Map<string, Map<string, RuleMessage[]>>();
  for (const { file, messages } of results) {
    const rules = index.get(file) ?? new Map<string, RuleMessage[]>();
    index.set(file, rules);
    for (const { ruleId, line, column, message } of messages) {
      if (ruleId === null) continue;
      const list = rules.get(ruleId) ?? [];
      list.push({ line, column, message });
      rules.set(ruleId, list);
    }
  }
  return index;
}

/** `src/a.ts:3:7`, `src/a.ts:3` without a column, the path alone without a line. */
export function located(
  file: string,
  line: number | undefined,
  column: number | undefined,
): string {
  if (line === undefined) return file;
  return `${file}:${String(line)}${column === undefined ? "" : `:${String(column)}`}`;
}

/** `message` on one line: no ANSI sequences or control characters, line breaks as one space. */
function oneLine(message: string): string {
  return message.replace(ANSI_SEQUENCE, "").replace(LINE_BREAK, " ").replace(CONTROL, "").trim();
}

/**
 * The lines under the offender line of `change`: every message of its rule in its file (ESLint
 * cannot tell the new ones from those the baseline allows), in file order (line, then column; ties
 * keep ESLint's order), at most `MESSAGE_CAP`, then `… <n> more`. Each message stays one line
 * (`oneLine`).
 */
export function messageLines({ file, rule }: CountChange, index: MessageIndex): string[] {
  const messages = [...(index.get(file)?.get(rule) ?? [])].sort(
    (a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
  );
  const shown = messages
    .slice(0, MESSAGE_CAP)
    .map(({ line, column, message }) => `  ${located(file, line, column)} ${oneLine(message)}`);
  const more = messages.length - shown.length;
  return more > 0 ? [...shown, `  … ${String(more)} more`] : shown;
}
