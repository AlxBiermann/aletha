// What a client with a bug gets: a status, a JSON error, and a list that did not change.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { client } from "../app.mjs";

export default async function drive(ctx, app) {
  const { http, db } = client(ctx);
  const list = `${app.url}/todos`;
  const refused = async (what, request, status, error) => {
    await http(`${what} is refused`, [
      ...[...request, "--expect-status", String(status)],
      ...["--expect-json", `=${JSON.stringify({ error })}`],
    ]);
    await db("and stores nothing", ["diff", "start"], {
      includes: ["table todos: 0 added, 0 removed, 0 changed"],
    });
  };

  await db("the table before", ["snapshot", "start", "--table", "todos", "--sqlite", app.db]);

  const notAnObject = "body must be a JSON object";
  const json = ["--header", "Content-Type: application/json"];
  await refused("broken JSON", ["POST", list, ...json, "--body", '{"title":'], 400, notAnObject);
  await refused("a JSON array", ["POST", list, "--body", '["Buy milk"]'], 400, notAnObject);

  const tooLarge = join(await ctx.tempDir(), "too-large.json");
  writeFileSync(tooLarge, JSON.stringify({ title: "x".repeat(100_000) }));
  await refused("a too large body", ["POST", list, "--body-file", tooLarge], 413, "body too large");

  const missing = `${list}/99`;
  await refused(
    "a change to a todo that is not there",
    ["PATCH", missing, "--body", '{"done":true}'],
    404,
    "no todo 99",
  );
  await refused("removing a todo that is not there", ["DELETE", missing], 404, "no todo 99");
  await refused("an unknown path", ["GET", `${app.url}/nowhere`], 404, "no route /nowhere");
  await refused("a method the path has not", ["DELETE", list], 405, "DELETE is not allowed here");
}
