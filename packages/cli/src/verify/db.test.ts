import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";
import { cleanTemps, expectOneLine, tempDir } from "./drive-web-harness.ts";

afterEach(cleanTemps);

/** Runs `aletha drive db <args>` in `cwd` with `extra` on top of a small environment. */
function db(cwd: string, args: readonly string[], extra: Record<string, string> = {}) {
  const { PATH = "", HOME = "" } = process.env;
  const env = { PATH, HOME, ...extra };
  const result = runCli(["drive", "db", ...args], { cwd, env });
  return { code: result.status, out: result.output, stderr: result.stderr };
}

/** A folder with the database `app.db` and a function that changes it, as an app would. */
function app() {
  const cwd = tempDir();
  const file = join(cwd, "app.db");
  const change = (sql: string): void => {
    const writer = new DatabaseSync(file);
    writer.exec(sql);
    writer.close();
  };
  change(
    `CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT, done INTEGER, raw BLOB);
     INSERT INTO todos VALUES (1, 'Buy milk', 0, NULL), (2, 'Walk dog', 1, x'01ff');
     CREATE TABLE log (text TEXT);`,
  );
  return { cwd, file, change };
}

const SOURCE = ["--sqlite", "app.db"];

describe("aletha drive db query on SQLite", () => {
  it("prints each row as JSON and passes when rows and count are the expected ones", () => {
    const { cwd } = app();
    const args = ["SELECT id, title, raw FROM todos WHERE done = ?1", "--param", "true"];
    const expected = ["--expect", '[{"title":"Walk dog","id":2,"raw":"x\'01ff\'"}]'];
    expect(db(cwd, ["query", ...args, ...SOURCE, ...expected, "--expect-rows", "1"])).toEqual({
      code: 0,
      out: `  {"id":2,"title":"Walk dog","raw":"x'01ff'"}\nrows: 1\n`,
      stderr: "",
    });
  });

  it("names row and column of a wrong value, and a wrong number of rows", () => {
    const { cwd } = app();
    const query = ["query", "SELECT id, done FROM todos ORDER BY id", ...SOURCE];
    const wrong = db(cwd, [...query, "--expect", '[{"id":1,"done":1},{"id":2,"done":1}]']);
    expect([wrong.code, wrong.stderr]).toEqual([
      1,
      "drive db: row 1, column done: expected 1, got 0\n",
    ]);
    const count = db(cwd, [...query, "--expect-rows", "3"]);
    expect([count.code, count.stderr]).toEqual([1, "drive db: expected 3 row(s), got 2\n"]);
  });

  it("prints an integer JSON cannot hold in full, and counts the rows it leaves out", () => {
    const { cwd } = app();
    expect(db(cwd, ["query", "SELECT 9007199254740993 AS n", ...SOURCE]).out).toContain(
      '{"n":"9007199254740993"}',
    );
    const many = `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 150) SELECT n FROM c`;
    expect(db(cwd, ["query", many, ...SOURCE]).out).toMatch(
      /\{"n":100\}\n {2}… 50 more\nrows: 150\n$/,
    );
  });

  it("lets the engine refuse every write and changes nothing", () => {
    const { cwd, file } = app();
    const before = readFileSync(file);
    const files = readdirSync(cwd);
    for (const write of [
      "DELETE FROM todos",
      "INSERT INTO log VALUES ('x')",
      "DROP TABLE todos",
      "VACUUM INTO 'copy.db'",
      "ATTACH 'other.db' AS other",
      "PRAGMA query_only = OFF",
    ]) {
      const { code, stderr } = db(cwd, ["query", write, ...SOURCE]);
      expect(code, write).toBe(1);
      expectOneLine(stderr, "drive db: the query failed: drive db only reads (SELECT)");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(cwd)).toEqual(files);
  });

  it("refuses a missing file without creating it, a file that is no database, and two databases", () => {
    const { cwd } = app();
    const missing = db(cwd, ["query", "SELECT 1", "--sqlite", "none.db"]);
    expect(missing.out).toMatch(
      /^drive db: cannot open .*none\.db \(start the app first, or check the path\): unable to open database file\n$/,
    );
    expect(existsSync(join(cwd, "none.db"))).toBe(false);
    writeFileSync(join(cwd, "text.db"), "no database".repeat(100));
    expect(db(cwd, ["query", "SELECT 1", "--sqlite", "text.db"]).out).toMatch(
      /file is not a database\n$/,
    );
    expectOneLine(
      db(cwd, ["query", "SELECT 1", ...SOURCE, "--postgres-env", "X"]).out,
      "drive db: name one database: --sqlite <file> or --postgres-env <NAME>",
    );
    expect(db(cwd, ["query", "SELECT 1", ...SOURCE, "--param", "milk"]).out).toMatch(
      /--param takes JSON/,
    );
  });
});

describe("aletha drive db snapshot and diff", () => {
  it("names the rows a request added, removed and changed, by primary key", () => {
    const { cwd, change } = app();
    expect(db(cwd, ["snapshot", "before", ...SOURCE, "--table", "todos"]).out).toBe(
      "snapshot: before (todos 2 row(s))\n",
    );
    expect(db(cwd, ["diff", "before"]).out).toBe("table todos: 0 added, 0 removed, 0 changed\n");
    change(
      `INSERT INTO todos VALUES (3, 'Call', 0, NULL); DELETE FROM todos WHERE id = 1;
       UPDATE todos SET done = 0 WHERE id = 2;`,
    );
    expect(db(cwd, ["diff", "before"])).toEqual({
      code: 0,
      out: [
        "table todos: 1 added, 1 removed, 1 changed",
        '  + {"id":3,"title":"Call","done":0,"raw":null}',
        '  - {"id":1,"title":"Buy milk","done":0,"raw":null}',
        "  ~ id=2: done 1 -> 0",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("refuses a table without a primary key, an unknown one, a name that needs escaping, and a missing snapshot", () => {
    const { cwd } = app();
    const snapshot = (table: string) => db(cwd, ["snapshot", "s", ...SOURCE, "--table", table]).out;
    expect(snapshot("log")).toMatch(/^drive db: table log has no primary key/);
    expect(snapshot("nope")).toMatch(/app\.db has no table nope\n$/);
    expect(snapshot('t"; DROP')).toMatch(/does not match/);
    expect(db(cwd, ["diff", "s"]).out).toMatch(/^drive db: no snapshot s in this session; run/);
  });
});

describe("aletha drive db snapshot of a table it cannot compare", () => {
  it("refuses rows that share a key with NULL in it", () => {
    const { cwd, change } = app();
    change("CREATE TABLE tags (name TEXT PRIMARY KEY); INSERT INTO tags VALUES (NULL), (NULL)");
    const { code, out } = db(cwd, ["snapshot", "s", ...SOURCE, "--table", "tags"]);
    expect(code).toBe(1);
    expectOneLine(
      out,
      "drive db: table tags has rows with the same primary key (NULL in it), so a diff cannot tell them apart; use drive db query",
    );
  });

  it("gives one line when the engine fails while it reads the rows", () => {
    const { cwd, change } = app();
    change(`CREATE TABLE bad (id INTEGER PRIMARY KEY, raw TEXT);
      INSERT INTO bad (raw) VALUES ('no json'); ALTER TABLE bad ADD COLUMN name AS (raw ->> '$.name')`);
    const { code, out } = db(cwd, ["snapshot", "s", ...SOURCE, "--table", "bad"]);
    expect(code).toBe(1);
    expectOneLine(out, "drive db: table bad: malformed JSON");
  });
});

/** A `psql` that logs its arguments, input and PG variables, and answers `reply`. */
function stubPsql(reply: { stdout?: string; stderr?: string; status?: number }) {
  const bin = tempDir();
  const log = join(bin, "psql.json");
  writeFileSync(
    join(bin, "psql"),
    `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const pg = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("PG")));
writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input: readFileSync(0, "utf8"), pg }));
process.stdout.write(${JSON.stringify(reply.stdout ?? "[]")});
process.stderr.write(${JSON.stringify(reply.stderr ?? "")});
process.exitCode = ${String(reply.status ?? 0)};
`,
  );
  chmodSync(join(bin, "psql"), 0o755);
  const read = () =>
    JSON.parse(readFileSync(log, "utf8")) as {
      args: string[];
      input: string;
      pg: Record<string, string>;
    };
  return { path: `${bin}:${process.env.PATH ?? ""}`, log, read };
}

const URL_VALUE = "postgres://app:s3cr%40t@127.0.0.1:5433/shop?sslmode=disable";

describe("aletha drive db on PostgreSQL", () => {
  it("runs psql with the URL in its environment, the query as a value, in a read-only transaction", () => {
    const cwd = tempDir();
    const psql = stubPsql({ stdout: '[{"id":1}]' });
    const env = {
      PATH: psql.path,
      ALETHA_DB_URL: URL_VALUE,
      PGHOSTADDR: "10.0.0.1",
      PGSERVICE: "x",
    };
    const sql = "SELECT id FROM t WHERE a = $1 AND b = $2;";
    const args = [
      "query",
      sql,
      "--postgres-env",
      "ALETHA_DB_URL",
      "--param",
      '"x"',
      "--param",
      "null",
    ];
    const { code, out } = db(cwd, [...args, "--expect", '{"id":1}'], env);
    expect([code, out]).toEqual([0, '  {"id":1}\nrows: 1\n']);
    const { args: given, input, pg } = psql.read();
    expect(pg).toEqual({
      PGHOST: "127.0.0.1",
      PGPORT: "5433",
      PGUSER: "app",
      PGPASSWORD: "s3cr@t",
      PGDATABASE: "shop",
      PGSSLMODE: "disable",
      PGCONNECT_TIMEOUT: "10",
      PGPASSFILE: "/dev/null",
      PGCLIENTENCODING: "UTF8",
    });
    expect(given).toContain("--set=query=SELECT id FROM t WHERE a = $1 AND b = $2");
    expect(given.join(" ")).not.toMatch(/s3cr|postgres:/);
    expect(input).toMatch(/^BEGIN TRANSACTION READ ONLY;\n/);
    expect(input).toContain("EXECUTE aletha_query(:'p1', NULL);\nROLLBACK;\n");
    expect(input).not.toContain("SELECT id FROM t");
  });

  it("keeps every digit of a bigint and a numeric, so neighbouring ids stay two rows", () => {
    const cwd = tempDir();
    const rows =
      '[{"id":9007199254740992,"n":0.12345678901234567},{"id":9007199254740993,"n":1.5}]';
    const env = { PATH: stubPsql({ stdout: rows }).path, DB: URL_VALUE };
    const query = ["query", "SELECT 1", "--postgres-env", "DB"];
    expect(db(cwd, [...query, "--expect", rows], env).out).toBe(
      '  {"id":9007199254740992,"n":"0.12345678901234567"}\n  {"id":"9007199254740993","n":1.5}\nrows: 2\n',
    );
    const wrong = rows.replace("9007199254740993", "9007199254740992");
    expect(db(cwd, [...query, "--expect", wrong], env).stderr).toBe(
      'drive db: row 2, column id: expected 9007199254740992, got "9007199254740993"\n',
    );
  });

  it("never prints the URL or its password, also when psql does", () => {
    const cwd = tempDir();
    const stderr = `psql: error: connection to ${URL_VALUE} failed: password s3cr@t is wrong\nmore\n`;
    const psql = stubPsql({ stderr, status: 2 });
    const env = { PATH: psql.path, ALETHA_DB_URL: URL_VALUE };
    const { code, out } = db(cwd, ["query", "SELECT 1", "--postgres-env", "ALETHA_DB_URL"], env);
    expect(code).toBe(1);
    expectOneLine(
      out,
      "drive db: the database does not answer: error: connection to *** failed: password *** is wrong; start it, or check the URL",
    );
  });

  it("refuses another host, an option that could name one, and a value that is no URL, before psql runs", () => {
    const cwd = tempDir();
    const psql = stubPsql({});
    const refusal = (value: string, ...more: string[]) =>
      db(cwd, ["query", "SELECT 1", "--postgres-env", "DB", ...more], {
        PATH: psql.path,
        DB: value,
      }).out;
    expect(refusal("postgres://a:hidden@db.example.com/x")).toMatch(
      /^drive db: DB names the host db\.example\.com, not this machine; pass --allow-host <host>/,
    );
    expect(refusal("postgres://127.0.0.1/x?host=db.example.com")).toMatch(
      /has the option host; drive db takes/,
    );
    expect(refusal("hidden")).toMatch(
      /^drive db: DB holds no postgres:\/\/ URL \(its value is not shown\)\n$/,
    );
    expect(refusal("")).toMatch(/^drive db: the variable DB is not set/);
    expect(existsSync(psql.log)).toBe(false);
    expect(refusal("postgres://db.example.com/x", "--allow-host", "db.example.com")).toBe(
      "rows: 0\n",
    );
    const url = db(cwd, ["query", "SELECT 1", "--postgres-env", URL_VALUE], { PATH: psql.path });
    expect(url.out).toMatch(/^drive db: --postgres-env takes the name of a variable/);
    expect(url.out).not.toContain("s3cr");
  });

  it("names the client to install when there is no psql", () => {
    const cwd = tempDir();
    mkdirSync(join(cwd, "empty"));
    const env = { PATH: join(cwd, "empty"), DB: URL_VALUE };
    const { out } = db(cwd, ["query", "SELECT 1", "--postgres-env", "DB"], env);
    expect(out).toMatch(/^drive db: psql is not on the PATH; install the PostgreSQL client/);
  });
});
