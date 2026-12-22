import { join } from "node:path";
import { once, stored } from "../app.mjs";

/** What a refused call looks like: exit 2, a message on standard error, nothing on standard output. */
const refused = (message) => ({ exit: 2, includes: [`err: ${message}`], excludes: ["out: "] });

export default async function drive(ctx, app) {
  await once(ctx, app, "a fresh list is empty", ["list"], {
    exit: 0,
    includes: ["out: no todos yet"],
    excludes: ["err: "],
  });

  await once(ctx, app, "add the first todo", ["add", "Buy milk"], {
    exit: 0,
    includes: ["out: added 1: Buy milk"],
    excludes: ["err: "],
  });
  await once(ctx, app, "add a second one with blanks around it", ["add", "  Walk dog  "], {
    exit: 0,
    includes: ["out: added 2: Walk dog"],
    excludes: ["err: "],
  });
  await once(ctx, app, "the next start lists both in order", ["list"], {
    exit: 0,
    includes: ["out: 1. [ ] Buy milk\nout: 2. [ ] Walk dog"],
    excludes: ["no todos yet", "out: 3.", "err: "],
  });
  const both = [
    ["Buy milk", false],
    ["Walk dog", false],
  ];
  await stored(ctx, app, "the file holds both, trimmed", both);

  const empty = refused("the text of a todo must not be empty");
  await once(ctx, app, "an empty text is refused", ["add", ""], empty);
  await once(ctx, app, "a text of blanks is refused", ["add", "   "], empty);
  await stored(ctx, app, "the refused texts were not stored", both);

  const unset = { ...app, command: ["./todo.mjs"] };
  const notSet = refused("TODO_FILE is not set; it names the file that holds the todos");
  await once(ctx, unset, "without TODO_FILE nothing is added", ["add", "Lost"], notSet);

  const folder = join(app.data, "missing");
  const file = join(folder, "todos.json");
  const nowhere = { ...app, command: ["env", `TODO_FILE=${file}`, "./todo.mjs"] };
  const noFolder = refused(`the folder of TODO_FILE does not exist: `);
  await once(ctx, nowhere, "a missing folder is refused", ["add", "Lost"], noFolder);
  await ctx.run("test", ["!", "-e", folder], { label: "and it was not created", exit: 0 });
  await stored(ctx, app, "the list is still the same", both);
}
