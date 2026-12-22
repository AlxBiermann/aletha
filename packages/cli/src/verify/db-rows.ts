import type { Row } from "@aletha/core";

/** A table's primary key columns (none without one) and its rows, up to a limit. */
export interface TableRows {
  readonly key: readonly string[];
  readonly rows: (limit: number) => Row[];
}

/** A database opened for reading only. */
export interface Database {
  readonly query: (sql: string, params: readonly unknown[]) => Row[];
  readonly table: (name: string) => TableRows;
  readonly close: () => void;
}
