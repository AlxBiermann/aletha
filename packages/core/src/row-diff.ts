import { jsonEqual, showJson } from "./http-expect.ts";

/** A database row as JSON: column name to value. */
export type Row = Readonly<Record<string, unknown>>;

/** What changed in one table between two reads, by primary key. */
export interface RowDiff {
  readonly added: readonly Row[];
  readonly removed: readonly Row[];
  readonly changed: readonly { readonly before: Row; readonly after: Row }[];
}

const keyOf = (row: Row, key: readonly string[]): string =>
  JSON.stringify(key.map((column) => row[column] ?? null));

/** Whether two rows have the same key: SQLite allows several NULLs in a primary key. */
export function repeatsKey(rows: readonly Row[], key: readonly string[]): boolean {
  return new Set(rows.map((row) => keyOf(row, key))).size < rows.length;
}

/** The rows of `after` that are new, those of `before` that are gone, and those that differ. */
export function diffRows(
  before: readonly Row[],
  after: readonly Row[],
  key: readonly string[],
): RowDiff {
  const old = new Map(before.map((row) => [keyOf(row, key), row]));
  const added: Row[] = [];
  const changed: { before: Row; after: Row }[] = [];
  for (const row of after) {
    const id = keyOf(row, key);
    const was = old.get(id);
    old.delete(id);
    if (was === undefined) added.push(row);
    else if (!jsonEqual(was, row)) changed.push({ before: was, after: row });
  }
  return { added, removed: [...old.values()], changed };
}

/** The columns of a changed row, one `<column> <before> -> <after>` each. */
function changes(before: Row, after: Row): string {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((column) => !jsonEqual(before[column], after[column]))
    .map((column) => `${column} ${showJson(before[column])} -> ${showJson(after[column])}`)
    .join(", ");
}

/** The lines `aletha drive db diff` prints for one table: the counts, then a line per row. */
export function renderRowDiff(table: string, key: readonly string[], diff: RowDiff): string[] {
  const { added, removed, changed } = diff;
  const counts = `${String(added.length)} added, ${String(removed.length)} removed, ${String(changed.length)} changed`;
  const name = (row: Row): string =>
    key.map((column) => `${column}=${showJson(row[column])}`).join(", ");
  return [
    `table ${table}: ${counts}`,
    ...added.map((row) => `  + ${JSON.stringify(row)}`),
    ...removed.map((row) => `  - ${JSON.stringify(row)}`),
    ...changed.map(({ before, after }) => `  ~ ${name(after)}: ${changes(before, after)}`),
  ];
}

/** One line per difference between the rows read and those expected, in order: row, column, values. */
export function rowProblems(got: readonly Row[], expected: readonly Row[]): string[] {
  const problems: string[] = [];
  if (got.length !== expected.length) {
    problems.push(`expected ${String(expected.length)} row(s), got ${String(got.length)}`);
  }
  expected.forEach((want, index) => {
    const row = got[index];
    if (row === undefined) return;
    for (const column of new Set([...Object.keys(want), ...Object.keys(row)])) {
      if (jsonEqual(row[column], want[column])) continue;
      const at = `row ${String(index + 1)}, column ${column}`;
      problems.push(`${at}: expected ${showJson(want[column])}, got ${showJson(row[column])}`);
    }
  });
  return problems;
}
