import { spawnSync } from "node:child_process";
import { maskSecrets } from "@aletha/core";
import type { Row } from "@aletha/core";
import type { Database, TableRows } from "./db-rows.ts";
import { DriveError } from "./failure.ts";
import { parseReply } from "./playwright.ts";

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
/** The most bytes of rows `psql` may answer with. */
const MAX_ANSWER_BYTES = 64 * 1024 * 1024;
const CONNECT_SECONDS = "10";
const STATEMENT_SECONDS = 30;

/** Options a PostgreSQL URL may carry, by the variable `psql` reads them from. */
const URL_OPTIONS: Readonly<Record<string, string>> = {
  application_name: "PGAPPNAME",
  sslmode: "PGSSLMODE",
  sslrootcert: "PGSSLROOTCERT",
};

/**
 * Runs the statement in `aletha.query` as one subquery of a prepared statement. The text reaches
 * the server as a value and is executed there inside the read-only transaction, so neither `psql`
 * nor this file reads it: a write is PostgreSQL's error, a `COMMIT` in it too.
 */
const PREPARE = `DO $aletha$ BEGIN
  EXECUTE 'PREPARE aletha_query AS SELECT coalesce(json_agg(r), ''[]'') FROM ('
    || current_setting('aletha.query') || E'\\n) r';
END $aletha$;`;

/** The input of `psql`: one read-only transaction that prints the rows as one JSON array. */
function script(params: readonly unknown[]): string {
  const values = params.map((value, index) =>
    value === null ? "NULL" : `:'p${String(index + 1)}'`,
  );
  const args = values.length === 0 ? "" : `(${values.join(", ")})`;
  return [
    "BEGIN TRANSACTION READ ONLY;",
    `SET LOCAL statement_timeout = '${String(STATEMENT_SECONDS)}s';`,
    "SELECT set_config('aletha.query', :'query', true) \\g /dev/null",
    PREPARE,
    `EXECUTE aletha_query${args};`,
    "ROLLBACK;",
    "",
  ].join("\n");
}

/** A JSON parameter as the text of a PostgreSQL literal. */
const asText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function part(value: string, name: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw new DriveError(`the URL in ${name} holds a % that escapes nothing`);
  }
}

/** The URL of the variable, checked: PostgreSQL, on this machine or a host the caller allowed. */
function databaseUrl(name: string, hosts: readonly string[], env: NodeJS.ProcessEnv): URL {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new DriveError(
      `the variable ${name} is not set; it holds the database URL, e.g. postgres://user@127.0.0.1:5432/app_test (aletha verify passes on ALETHA_DB_… only)`,
    );
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || !["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new DriveError(`${name} holds no postgres:// URL (its value is not shown)`);
  }
  if (LOOPBACK_HOSTS.includes(url.hostname) || hosts.includes(url.hostname)) return url;
  const host = url.hostname === "" ? "no host" : `the host ${url.hostname}`;
  throw new DriveError(
    `${name} names ${host}, not this machine; pass --allow-host <host> for a test database elsewhere, never for production`,
  );
}

/**
 * The environment `psql` connects with: the caller's without its own `PG…` settings (one of them
 * could name another server), the URL taken apart into variables, and no password file.
 */
function connection(url: URL, name: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const kept = Object.entries(env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith("PG"),
  );
  const options = [...url.searchParams].map(([option, value]): [string, string] => {
    const variable = Object.hasOwn(URL_OPTIONS, option) ? URL_OPTIONS[option] : undefined;
    if (variable !== undefined) return [variable, value];
    const known = Object.keys(URL_OPTIONS).join(", ");
    throw new DriveError(`the URL in ${name} has the option ${option}; drive db takes ${known}`);
  });
  const given: [string, string][] = [
    ["PGHOST", url.hostname.replace(/^\[|\]$/g, "")],
    ["PGPORT", url.port],
    ["PGUSER", part(url.username, name)],
    ["PGPASSWORD", part(url.password, name)],
    ["PGDATABASE", part(url.pathname.slice(1), name)],
    ...options,
  ];
  return {
    ...Object.fromEntries(kept),
    PGCONNECT_TIMEOUT: CONNECT_SECONDS,
    PGPASSFILE: "/dev/null",
    PGCLIENTENCODING: "UTF8",
    ...Object.fromEntries(given.filter(([, value]) => value !== "")),
  };
}

/** The one line that says why `psql` failed: its first error, without the position in our input. */
function failure(stderr: string, status: number | null): string {
  const lines = stderr.split("\n").map((line) => line.replace(/^psql:(?:<stdin>:\d+: )? ?/, ""));
  const line = (
    lines.find((text) => /\b(?:ERROR|FATAL|error):/.test(text)) ??
    lines[0] ??
    ""
  ).replace(/ at character \d+$/, "");
  if (status === 2) return `the database does not answer: ${line}; start it, or check the URL`;
  return line.includes("read-only transaction")
    ? `the query failed, drive db only reads (SELECT): ${line}`
    : `the query failed: ${line}`;
}

/** Runs one statement through `psql` and reads its rows. */
function run(
  env: Record<string, string>,
  hide: (text: string) => string,
  sql: string,
  params: readonly unknown[],
): Row[] {
  const query = sql.replace(/[\s;]+$/, "");
  const variables = [
    ["ON_ERROR_STOP", "1"],
    ["VERBOSITY", "terse"],
    ["query", query],
  ].concat(params.map((value, index) => [`p${String(index + 1)}`, asText(value)]));
  const args = [
    "-X",
    "-q",
    "-A",
    "-t",
    "-w",
    ...variables.map(([k, v]) => `--set=${k ?? ""}=${v ?? ""}`),
  ];
  const result = spawnSync("psql", args, {
    encoding: "utf8",
    env,
    input: script(params),
    maxBuffer: MAX_ANSWER_BYTES,
  });
  if (result.error !== undefined) {
    const { code } = result.error as NodeJS.ErrnoException;
    if (code === "ENOENT") {
      throw new DriveError(
        "psql is not on the PATH; install the PostgreSQL client (brew install libpq, apt-get install postgresql-client)",
      );
    }
    if (code === "ENOBUFS") throw new DriveError("the rows are above 64 MiB; add a LIMIT");
    throw new DriveError(`cannot run psql: ${hide(result.error.message)}`);
  }
  if (result.status !== 0) throw new DriveError(hide(failure(result.stderr, result.status)));
  const rows = parseReply(result.stdout);
  if (!Array.isArray(rows)) throw new DriveError("psql answered with something else than rows");
  return rows as Row[];
}

const PRIMARY_KEY = `SELECT a.attname AS name
FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
WHERE i.indisprimary AND i.indrelid = $1::regclass
ORDER BY array_position(i.indkey::int2[], a.attnum)`;

/**
 * The PostgreSQL database whose URL the variable `name` holds, read through the `psql` on the
 * `PATH`. The URL and its password reach `psql` through its environment and no output.
 */
export function openPostgres(
  name: string,
  hosts: readonly string[],
  caller: NodeJS.ProcessEnv,
): Database {
  const url = databaseUrl(name, hosts, caller);
  const env = connection(url, name, caller);
  const secrets = [caller[name] ?? "", url.password, env.PGPASSWORD ?? ""];
  const hide = (text: string): string =>
    maskSecrets(
      text,
      secrets.filter((s) => s !== ""),
    );
  const query = (sql: string, params: readonly unknown[]): Row[] => run(env, hide, sql, params);
  const table = (given: string): TableRows => {
    const quoted = given
      .split(".")
      .map((word) => `"${word}"`)
      .join(".");
    return {
      key: query(PRIMARY_KEY, [quoted]).map((row) => String(row.name)),
      rows: (limit) => query(`SELECT * FROM ${quoted} LIMIT ${String(limit)}`, []),
    };
  };
  return { query, table, close: () => undefined };
}
