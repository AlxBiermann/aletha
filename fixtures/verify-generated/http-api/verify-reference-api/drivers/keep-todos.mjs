// The journey of a client that keeps a todo list: read, add, tick off, rename, remove.
import { client } from "../app.mjs";

const SEED = '[{"id":1,"title":"Read the docs","done":true},{"id":2,"title":"Write a test","done":false}]';
const UNCHANGED = { includes: ["table todos: 0 added, 0 removed, 0 changed"] };

export default async function drive(ctx, app) {
  const { http, db } = client(ctx);
  const list = `${app.url}/todos`;
  const todo = `${list}/%{id}`;
  const table = ["--table", "todos", "--sqlite", app.db];

  await http("a new list holds the two seeded todos", [
    ...["GET", list, "--expect-status", "200", "--expect-json", `=${SEED}`],
  ]);

  await db("the table before", ["snapshot", "start", ...table]);
  await http("add a todo", [
    ...["POST", list, "--body", '{"title":"  Buy milk "}', "--expect-status", "201"],
    ...["--expect-json", '={"id":3,"title":"Buy milk","done":false}'],
    ...["--expect-header", "location: /todos/3", "--save", "id=/id"],
  ]);
  await db("it is stored trimmed and open, and nothing else changed", ["diff", "start"], {
    includes: [
      "table todos: 1 added, 0 removed, 0 changed",
      '+ {"id":3,"title":"Buy milk","done":0}',
    ],
  });
  await http("the list ends with it", [
    ...["GET", list, "--expect-status", "200"],
    ...["--expect-json", '/2={"id":3,"title":"Buy milk","done":false}'],
  ]);

  await db("the table with the todo", ["snapshot", "added", ...table]);
  await http("a blank title is refused", [
    ...["POST", list, "--body", '{"title":"  "}', "--expect-status", "422"],
    ...["--expect-json", '/error="title must not be empty"'],
  ]);
  await db("and adds nothing", ["diff", "added"], UNCHANGED);

  await http("tick it off", [
    ...["PATCH", todo, "--body", '{"done":true}', "--expect-status", "200"],
    ...["--expect-json", '={"id":3,"title":"Buy milk","done":true}'],
  ]);
  await db("only its done changed", ["diff", "added"], {
    includes: ["table todos: 0 added, 0 removed, 1 changed", "~ id=3: done 0 -> 1"],
  });

  await db("the table with the todo done", ["snapshot", "done", ...table]);
  await http("rename it", [
    ...["PATCH", todo, "--body", '{"title":"Buy oat milk"}', "--expect-status", "200"],
    ...["--expect-json", '={"id":3,"title":"Buy oat milk","done":true}'],
  ]);
  await db("only its title changed", ["diff", "done"], {
    includes: [
      "table todos: 0 added, 0 removed, 1 changed",
      '~ id=3: title "Buy milk" -> "Buy oat milk"',
    ],
  });

  await db("the table with the todo renamed", ["snapshot", "renamed", ...table]);
  await http("a change with one bad value is refused", [
    ...["PATCH", todo, "--body", '{"title":"Half a change","done":"yes"}'],
    ...["--expect-status", "422", "--expect-json", '/error="done must be true or false"'],
  ]);
  await db("and its good value is not stored either", ["diff", "renamed"], UNCHANGED);

  await http("remove it", ["DELETE", todo, "--expect-status", "204"]);
  await db("only its row is gone", ["diff", "renamed"], {
    includes: ["table todos: 0 added, 1 removed, 0 changed", '- {"id":3,'],
  });
  await http("the list is the seeded one again", [
    ...["GET", list, "--expect-status", "200", "--expect-json", `=${SEED}`],
  ]);
}
