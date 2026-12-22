// Driver of features/drive-db.md: `aletha drive db` on a scratch SQLite file. Contract: ../SKILL.md.
// PostgreSQL needs a server, so its path is tested with a stub `psql` in the CLI's own tests.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  expectExact,
  expectRun,
  makeTempDir,
  node,
} from "../scripts/drive.mjs";

export const fixtures = ["drive/db/app.mjs"];

const SOURCE = ["--sqlite", "app.db"];

/** Changes the database as the app would. */
function change(cwd, sql) {
  const app = join(FIXTURES, fixtures[0]);
  const { code, stderr } = node(["--disable-warning=ExperimentalWarning", app, "app.db", sql], cwd);
  if (code !== 0) throw new DriveFailure(`the scratch app failed: ${stderr}`);
}

function queries(cwd) {
  const select = ["drive", "db", "query", "SELECT id, title FROM todos WHERE done = ?1", ...SOURCE];
  expectExact({
    label: "the rows are printed and are the expected ones",
    args: [...select, "--param", "false", "--expect", '[{"id":1,"title":"Buy milk"}]'],
    cwd,
    exit: 0,
    out: '  {"id":1,"title":"Buy milk"}\nrows: 1\n',
  });
  expectRun({
    label: "a wrong value names row and column",
    args: [...select, "--param", "true", "--expect", '[{"id":2,"title":"Walk cat"}]'],
    cwd,
    exit: 1,
    includes: ['drive db: row 1, column title: expected "Walk cat", got "Walk dog"\n'],
  });
}

function writes(cwd) {
  const before = readFileSync(join(cwd, "app.db"));
  const files = readdirSync(cwd).join(" ");
  for (const sql of ["DELETE FROM todos", "VACUUM INTO 'copy.db'"]) {
    expectRun({
      label: `the engine refuses ${sql}`,
      args: ["drive", "db", "query", sql, ...SOURCE],
      cwd,
      exit: 1,
      includes: ["drive db: the query failed: drive db only reads (SELECT)\n"],
    });
  }
  const same = readFileSync(join(cwd, "app.db")).equals(before);
  if (!same || readdirSync(cwd).join(" ") !== files) {
    throw new DriveFailure("a refused write changed a file");
  }
}

function diffs(cwd) {
  const diff = ["drive", "db", "diff", "before"];
  expectRun({
    label: "a snapshot keeps the rows of a table",
    args: ["drive", "db", "snapshot", "before", "--table", "todos", ...SOURCE],
    cwd,
    exit: 0,
    includes: ["snapshot: before (todos 2 row(s))\n"],
  });
  expectExact({
    label: "nothing changed yet",
    args: diff,
    cwd,
    exit: 0,
    out: "table todos: 0 added, 0 removed, 0 changed\n",
  });
  change(
    cwd,
    "INSERT INTO todos VALUES (3, 'Call Ada', 0); DELETE FROM todos WHERE id = 1; UPDATE todos SET done = 0 WHERE id = 2",
  );
  expectExact({
    label: "the diff names the row added, removed and changed",
    args: diff,
    cwd,
    exit: 0,
    out: [
      "table todos: 1 added, 1 removed, 1 changed",
      '  + {"id":3,"title":"Call Ada","done":0}',
      '  - {"id":1,"title":"Buy milk","done":0}',
      "  ~ id=2: done 1 -> 0",
      "",
    ].join("\n"),
  });
}

export default function drive() {
  const cwd = makeTempDir();
  change(
    cwd,
    "CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT, done INTEGER); INSERT INTO todos VALUES (1, 'Buy milk', 0), (2, 'Walk dog', 1)",
  );
  queries(cwd);
  writes(cwd);
  expectRun({
    label: "a database that is not there is not created",
    args: ["drive", "db", "query", "SELECT 1", "--sqlite", "none.db"],
    cwd,
    exit: 1,
    includes: ["(start the app first, or check the path): unable to open database file\n"],
  });
  diffs(cwd);
}
