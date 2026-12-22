// The todos of the reference API, in a SQLite file.
import { DatabaseSync } from "node:sqlite";

/** What a new database holds, so an app that was never used shows something. */
const SEED = [
  { title: "Read the docs", done: true },
  { title: "Write a test", done: false },
];

const asTodo = ({ id, title, done }) => ({ id, title, done: done === 1 });

/** Opens the database at `file`; a new one gets its table and the seed. */
export function openStore(file) {
  const db = new DatabaseSync(file);
  const isNew = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'todos'").get() === undefined;
  if (isNew) {
    db.exec(
      "CREATE TABLE todos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, done INTEGER NOT NULL)",
    );
  }
  const insert = db.prepare("INSERT INTO todos (title, done) VALUES (?, ?)");
  const byId = db.prepare("SELECT id, title, done FROM todos WHERE id = ?");

  const get = (id) => {
    const row = byId.get(id);
    return row === undefined ? null : asTodo(row);
  };
  const add = ({ title, done }) => get(insert.run(title, done ? 1 : 0).lastInsertRowid);
  if (isNew) SEED.forEach(add);

  return {
    get,
    add,
    list: () => db.prepare("SELECT id, title, done FROM todos ORDER BY id").all().map(asTodo),
    /** Stores the todo as given; its `id` exists. */
    update: ({ id, title, done }) => {
      db.prepare("UPDATE todos SET title = ?, done = ? WHERE id = ?").run(title, done ? 1 : 0, id);
      return get(id);
    },
    /** True when there was such a todo. */
    remove: (id) => db.prepare("DELETE FROM todos WHERE id = ?").run(id).changes === 1,
    close: () => db.close(),
  };
}
