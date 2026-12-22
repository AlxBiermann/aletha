import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Row } from "@aletha/core";
import type { Database, TableRows } from "./db-rows.ts";
import { DriveError } from "./failure.ts";

/** Milliseconds a read waits for a writer to release its lock. */
const BUSY_MS = 5000;

/**
 * Node's SQLite, loaded on first use and without its `ExperimentalWarning` on standard error: a
 * static import would print it for every `aletha` command.
 */
function sqlite(): typeof import("node:sqlite") {
  const emitWarning = Reflect.get<NodeJS.Process, "emitWarning">(process, "emitWarning");
  process.emitWarning = () => undefined;
  try {
    return process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** A SQLite value as JSON: an integer JSON cannot hold as text, a blob as `x'<hex>'`. */
function asJson(value: unknown): unknown {
  if (typeof value === "bigint") {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : String(value);
  }
  return value instanceof Uint8Array ? `x'${Buffer.from(value).toString("hex")}'` : value;
}

/** A JSON parameter as SQLite takes it: a boolean as 1 or 0, an array or object as JSON text. */
function asInput(value: unknown): SQLInputValue {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || typeof value === "number" || typeof value === "string") return value;
  return JSON.stringify(value);
}

function read(db: DatabaseSync, sql: string, params: readonly unknown[] = []): Row[] {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement
    .all(...params.map(asInput))
    .map((row) =>
      Object.fromEntries(Object.entries(row).map(([column, value]) => [column, asJson(value)])),
    );
}

/** `action`, with SQLite's error as one refusal. */
function refusing<T>(what: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    const { message } = error;
    const why = /not authorized|authorization denied|readonly database/.test(message)
      ? "drive db only reads (SELECT)"
      : message;
    throw new DriveError(`${what}: ${why}`);
  }
}

/**
 * SQLite denies everything but reading rows while a caller's statement is prepared and run: the
 * read-only mode alone lets `VACUUM INTO` write a new file.
 */
function allowReadsOnly(db: DatabaseSync): void {
  const { constants } = sqlite();
  const reads: readonly number[] = [
    constants.SQLITE_SELECT,
    constants.SQLITE_READ,
    constants.SQLITE_FUNCTION,
    constants.SQLITE_RECURSIVE,
  ];
  db.setAuthorizer((action) =>
    reads.includes(action) ? constants.SQLITE_OK : constants.SQLITE_DENY,
  );
}

/** Opens the SQLite database `file` for reading; the engine refuses every write. */
export function openSqlite(file: string): Database {
  const { DatabaseSync: Sqlite } = sqlite();
  const db = refusing(`cannot open ${file} (start the app first, or check the path)`, () => {
    const opened = new Sqlite(file, { readOnly: true, timeout: BUSY_MS });
    opened.exec("PRAGMA query_only = ON; SELECT count(*) FROM sqlite_schema");
    return opened;
  });
  const table = (name: string): TableRows =>
    refusing(`table ${name}`, () => {
      const columns = read(db, "SELECT name, pk FROM pragma_table_info(?) ORDER BY pk", [name]);
      if (columns.length === 0) throw new DriveError(`${file} has no table ${name}`);
      const key = columns.filter(({ pk }) => pk !== 0).map((column) => String(column.name));
      const rows = (limit: number): Row[] =>
        refusing(`table ${name}`, () => read(db, `SELECT * FROM "${name}" LIMIT ${String(limit)}`));
      return { key, rows };
    });
  return {
    table,
    query: (sql, params) => {
      allowReadsOnly(db);
      return refusing("the query failed", () => read(db, sql, params));
    },
    close: () => {
      db.close();
    },
  };
}
