import { isReservedClass } from "./correction.ts";
import type { Correction } from "./correction.ts";

/** A reusable mistake class and its examples, without queue metadata. */
export interface CorrectionCandidate {
  readonly class: string;
  readonly notes: readonly string[];
}

// Maximum number of options in a Choice (decision.ts).
const CHOICE_LIMIT = 255;

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function overlap(wanted: ReadonlySet<string>, name: string, notes: readonly string[]): number {
  const shared = new Set<string>();
  function collect(text: string): void {
    for (const word of words(text)) {
      if (wanted.has(word)) shared.add(word);
    }
  }
  collect(name);
  for (const note of notes) {
    if (shared.size === wanted.size) break;
    collect(note);
  }
  return shared.size;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** Select from a parsed queue by word overlap only when necessary; present in code-unit order. */
export function correctionShortlist(
  note: string,
  entries: readonly Correction[],
): CorrectionCandidate[] {
  const byClass = new Map<string, string[]>();
  for (const { class: name, note: example } of entries) {
    // Before triage existed, collected signals carried their kind as the class.
    if (isReservedClass(name) || name === "revert" || name === "workaround-comment") continue;
    const notes = byClass.get(name);
    if (notes === undefined) byClass.set(name, [example]);
    else notes.push(example);
  }

  const wanted = byClass.size > CHOICE_LIMIT ? new Set(words(note)) : undefined;
  const ranked = Array.from(byClass, ([name, notes]) => ({
    name,
    notes,
    score: wanted === undefined ? 0 : overlap(wanted, name, notes),
  }));
  if (ranked.length > CHOICE_LIMIT) {
    ranked.sort((a, b) => b.score - a.score || byName(a, b));
    ranked.length = CHOICE_LIMIT;
  }
  return ranked.sort(byName).map(({ name, notes }) => ({ class: name, notes: notes.sort() }));
}
