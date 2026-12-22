import { resolve } from "node:path";
import {
  diffRows,
  parseDbSnapshot,
  parseJson,
  renderRowDiff,
  repeatsKey,
  rowProblems,
} from "@aletha/core";
import type { DbSource, Row } from "@aletha/core";
import { Command } from "commander";
import { openPostgres } from "./db-postgres.ts";
import type { Database } from "./db-rows.ts";
import { openSqlite } from "./db-sqlite.ts";
import {
  checkName,
  collect,
  runDrive,
  sessionDir,
  sessionOptions,
  wholeNumber,
} from "./drive-options.ts";
import type { DriveOptions } from "./drive-options.ts";
import { readState, writeState } from "./drive-state.ts";
import { DriveError } from "./failure.ts";

/** Lines of rows an action prints; the rest is counted. */
const MAX_LINES = 100;
const MAX_LINE_CHARS = 2000;
/** Rows of a table a snapshot takes. */
const MAX_TABLE_ROWS = 10_000;
/** A table, optionally with its schema: letters, digits, `_` and `$`, so it needs no escaping. */
const TABLE = /^[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)?$/;

/** The options that name the database. */
interface SourceOptions extends DriveOptions {
  sqlite?: string;
  postgresEnv?: string;
  allowHost: string[];
}

interface QueryOptions extends SourceOptions {
  param: string[];
  expect?: string;
  expectRows?: string;
}

function sourceOf({ sqlite, postgresEnv, allowHost }: SourceOptions): DbSource {
  if (sqlite !== undefined && postgresEnv === undefined) {
    return { kind: "sqlite", file: resolve(sqlite) };
  }
  if (sqlite === undefined && postgresEnv !== undefined) {
    if (/^[A-Za-z_]\w*$/.test(postgresEnv)) {
      return { kind: "postgres", env: postgresEnv, hosts: allowHost };
    }
    throw new DriveError(
      "--postgres-env takes the name of a variable that holds the URL, never the URL itself",
    );
  }
  throw new DriveError("name one database: --sqlite <file> or --postgres-env <NAME>");
}

/** Opens the database, runs `action` and closes it, also after a refusal. */
function using<T>(source: DbSource, action: (db: Database) => T): T {
  const db =
    source.kind === "sqlite"
      ? openSqlite(source.file)
      : openPostgres(source.env, source.hosts, process.env);
  try {
    return action(db);
  } finally {
    db.close();
  }
}

/** `lines` as printed: each cut to its length, and only the first ones. */
function printLines(lines: readonly string[]): void {
  for (const line of lines.slice(0, MAX_LINES)) {
    console.log(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line);
  }
  if (lines.length > MAX_LINES) console.log(`  … ${String(lines.length - MAX_LINES)} more`);
}

/** `text` of an option as JSON. */
function json(text: string, option: string, form: string): unknown {
  const value = parseJson(text);
  if (value !== undefined) return value;
  throw new DriveError(`${option} takes ${form}, got ${JSON.stringify(text)}`);
}

/** The rows of `--expect`: a JSON array of objects, or one object for one row. */
function expectedRows(text: string): Row[] {
  const form = 'the rows as JSON, e.g. [{"title":"Buy milk"}]';
  const value = json(text, "--expect", form);
  const rows: unknown[] = Array.isArray(value) ? value : [value];
  if (rows.every((row): row is Row => typeof row === "object" && row !== null)) return rows;
  throw new DriveError(`--expect takes ${form}, got ${JSON.stringify(text)}`);
}

function query(sql: string, options: QueryOptions): string[] {
  sessionDir(options);
  const params = options.param.map((text) => json(text, "--param", 'JSON, e.g. 3 or "text"'));
  const expected = options.expect === undefined ? null : expectedRows(options.expect);
  const count =
    options.expectRows === undefined
      ? null
      : wholeNumber(options.expectRows, "--expect-rows", [0, 999_999_999]);
  const rows = using(sourceOf(options), (db) => db.query(sql, params));
  printLines(rows.map((row) => `  ${JSON.stringify(row)}`));
  console.log(`rows: ${String(rows.length)}`);
  const problems = expected === null ? [] : rowProblems(rows, expected);
  if (count !== null && count !== rows.length) {
    problems.unshift(`expected ${String(count)} row(s), got ${String(rows.length)}`);
  }
  return problems;
}

/** The file of snapshot `name` in the session's output directory. */
const snapshotFile = (name: string): string => `db-${name}.json`;

/** The primary key and all rows of `table`; refused without a key or with too many rows. */
function readTable(db: Database, name: string): { name: string; key: string[]; rows: Row[] } {
  const { key, rows: read } = db.table(name);
  if (key.length === 0) {
    throw new DriveError(
      `table ${name} has no primary key to tell its rows apart; use drive db query`,
    );
  }
  const rows = read(MAX_TABLE_ROWS + 1);
  if (rows.length > MAX_TABLE_ROWS) {
    throw new DriveError(
      `table ${name} has more than ${String(MAX_TABLE_ROWS)} rows; use drive db query on the rows that matter`,
    );
  }
  if (repeatsKey(rows, key)) {
    throw new DriveError(
      `table ${name} has rows with the same primary key (NULL in it), so a diff cannot tell them apart; use drive db query`,
    );
  }
  return { name, key: [...key], rows };
}

function snapshot(name: string, options: SourceOptions & { table: string[] }): string[] {
  checkName(name, "the snapshot");
  const out = sessionDir(options);
  if (options.table.length === 0) throw new DriveError("name each table with --table <name>");
  const refused = options.table.find((table) => !TABLE.test(table));
  if (refused !== undefined) {
    throw new DriveError(`--table ${JSON.stringify(refused)} does not match ${TABLE.source}`);
  }
  const source = sourceOf(options);
  const tables = using(source, (db) => options.table.map((table) => readTable(db, table)));
  writeState(out, snapshotFile(name), { schema: 1, source, tables });
  const counts = tables.map((table) => `${table.name} ${String(table.rows.length)} row(s)`);
  console.log(`snapshot: ${name} (${counts.join(", ")})`);
  return [];
}

function diff(name: string, options: DriveOptions): string[] {
  checkName(name, "the snapshot");
  const take = `run \`aletha drive db snapshot ${name} … --session ${options.session}\` before the change`;
  const before = readState(sessionDir(options), snapshotFile(name), parseDbSnapshot, take);
  if (before === null) throw new DriveError(`no snapshot ${name} in this session; ${take}`);
  using(before.source, (db) => {
    for (const table of before.tables) {
      const { key, rows } = readTable(db, table.name);
      printLines(renderRowDiff(table.name, key, diffRows(table.rows, rows, key)));
    }
  });
  return [];
}

function sourceOptions(command: Command): Command {
  return sessionOptions(command)
    .option("--sqlite <file>", "a SQLite database file")
    .option(
      "--postgres-env <NAME>",
      "the environment variable that holds a PostgreSQL URL; psql must be on the PATH",
    )
    .option("--allow-host <host>", "a PostgreSQL host besides this machine", collect, []);
}

/** `aletha drive db query|snapshot|diff`. */
export function dbCommand(): Command {
  const db = new Command("db").description(
    "read the state a request left in a SQLite or PostgreSQL database; for test data, never production",
  );
  sourceOptions(db.command("query <select>"))
    .description("run one SELECT, print its rows as JSON and judge them; a write is refused")
    .option("--param <json>", "a value for ?1 (SQLite) or $1 (PostgreSQL), in order", collect, [])
    .option("--expect <json>", "exit 1 unless these are the rows, in this order")
    .option("--expect-rows <n>", "exit 1 unless there are so many rows")
    .action(async (sql: string, options: QueryOptions) => {
      process.exitCode = await runDrive("db", () => query(sql, options));
    });
  sourceOptions(db.command("snapshot <name>"))
    .description("keep the rows of tables, to compare with later")
    .option("--table <name>", "a table with a primary key (repeatable)", collect, [])
    .action(async (name: string, options: SourceOptions & { table: string[] }) => {
      process.exitCode = await runDrive("db", () => snapshot(name, options));
    });
  sessionOptions(db.command("diff <name>"))
    .description("print the rows added, removed and changed since the snapshot")
    .action(async (name: string, options: DriveOptions) => {
      process.exitCode = await runDrive("db", () => diff(name, options));
    });
  return db;
}
