import type { CountChange } from "@trellis/core";

/** At most this many messages are printed under one offender line. */
const MESSAGE_CAP = 5;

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
    for (const { ruleId, line, column, message } of messages) {
      if (ruleId === null) continue;
      rules.set(ruleId, [...(rules.get(ruleId) ?? []), { line, column, message }]);
    }
    index.set(file, rules);
  }
  return index;
}

/** `src/a.ts:3:7`, or less when ESLint gave no line or column. */
export function located(
  file: string,
  line: number | undefined,
  column: number | undefined,
): string {
  const at = [line, column].filter((n) => n !== undefined).map((n) => `:${String(n)}`);
  return `${file}${at.join("")}`;
}

/**
 * The lines under the offender line of `change`: every message of its rule in its file (ESLint
 * cannot tell the new ones from those the baseline allows), in file order (line, then column; ties
 * keep ESLint's order), at most `MESSAGE_CAP`, then `… <n> more`. A line break inside a message
 * becomes one space, so each message stays one line.
 */
export function messageLines({ file, rule }: CountChange, index: MessageIndex): string[] {
  const messages = [...(index.get(file)?.get(rule) ?? [])].sort(
    (a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
  );
  const shown = messages.slice(0, MESSAGE_CAP).map(({ line, column, message }) => {
    const text = message.replace(/\s*[\r\n]+\s*/g, " ");
    return `  ${located(file, line, column)} ${text}`;
  });
  const more = messages.length - shown.length;
  return more > 0 ? [...shown, `  … ${String(more)} more`] : shown;
}
