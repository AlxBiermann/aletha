// An operator restarts the API on the same database file: the list is the one clients left.
import { client, startServer } from "../app.mjs";

export default async function drive(ctx, app) {
  const { http, db } = client(ctx);

  await http("reopen a seeded todo", [
    ...["PATCH", `${app.url}/todos/1`, "--body", '{"done":false}', "--expect-status", "200"],
  ]);
  await http("remove the other seeded todo", [
    ...["DELETE", `${app.url}/todos/2`, "--expect-status", "204"],
  ]);
  await http("add a todo", [
    ...["POST", `${app.url}/todos`, "--body", '{"title":"Buy milk"}', "--expect-status", "201"],
  ]);
  await db("the table before the restart", [
    ...["snapshot", "before", "--table", "todos", "--sqlite", app.db],
  ]);

  await app.stop();
  await http("the stopped API answers no more", ["GET", `${app.url}/todos`], {
    exit: 1,
    includes: ["nothing listens at"],
  });

  const { url } = await startServer(ctx, app.db);
  await db("the restart changed no row and seeded nothing", ["diff", "before"], {
    includes: ["table todos: 0 added, 0 removed, 0 changed"],
  });
  await http("the list is the one before the restart", [
    ...["GET", `${url}/todos`, "--expect-status", "200", "--expect-json"],
    '=[{"id":1,"title":"Read the docs","done":false},{"id":3,"title":"Buy milk","done":false}]',
  ]);
  await http("a todo added now gets the next id", [
    ...["POST", `${url}/todos`, "--body", '{"title":"Water the plants"}'],
    ...["--expect-status", "201", "--expect-json", "/id=4"],
  ]);
  await db("and is stored in the same file", ["diff", "before"], {
    includes: [
      "table todos: 1 added, 0 removed, 0 changed",
      '+ {"id":4,"title":"Water the plants","done":0}',
    ],
  });
}
