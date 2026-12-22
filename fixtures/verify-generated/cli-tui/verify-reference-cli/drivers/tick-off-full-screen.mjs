import { once, stored, tty } from "../app.mjs";

/** Runs the command, says how it ended, then reads a line from the same terminal. */
const THEN_READ = '"$@"; echo "left with $?"; read line; echo "read $line"';
const LONG = "Water the plants in the living room";

export default async function drive(ctx, app) {
  const step = (label, args, expect) => tty(ctx, label, args, expect);
  const open = (label) =>
    step(label, ["start", "--", "sh", "-c", THEN_READ, "sh", ...app.command, "ui"]);
  /** After the key that leaves: the exit code, the view gone, and a typed line arrives. */
  const terminalIsBack = async (code) => {
    await step(`the view ended with ${code}`, ["wait", `^left with ${code}$`]);
    await step("the view is gone from the screen", ["screen"], {
      excludes: ["full-screen view", "Aletha reference CLI", "q leaves"],
    });
    await step("type into the same terminal", ["send", "hello"]);
    await step("the terminal shows what is typed", ["wait", "^hello$"]);
    await step("end the line", ["press", "Enter"]);
    await step("the line arrives", ["wait", "^read hello$"]);
  };

  await open("open the view on an empty list");
  await step("it says that there is nothing", ["wait", "^No todos yet$"]);
  await step("leave", ["press", "q"]);
  await terminalIsBack(0);

  for (const title of ["Buy milk", "Walk dog", LONG]) {
    await once(ctx, app, `add ${title}`, ["add", title], { exit: 0 });
  }
  await open("open the view on three todos");
  await step("the first one is selected", ["wait", "^> \\[ \\] Buy milk$"]);
  await step("the whole list and the help are there", ["screen"], {
    includes: [
      "|   [ ] Walk dog",
      `|   [ ] ${LONG}`,
      "| up/down move, space toggles, q leaves",
      "full-screen view",
    ],
  });

  await step("up on the first one", ["press", "ArrowUp"]);
  await step("then down", ["press", "ArrowDown"]);
  await step("up had stopped at the first: now the second", ["wait", "^> \\[ \\] Walk dog$"]);
  await step("down", ["press", "ArrowDown"]);
  await step("the last one is selected", ["wait", `^> \\[ \\] ${LONG}$`]);
  await step("down on the last one", ["press", "ArrowDown"]);
  await step("then up", ["press", "ArrowUp"]);
  await step("down had stopped at the last: now the second", ["wait", "^> \\[ \\] Walk dog$"]);

  await step("tick it off", ["press", "Space"]);
  await step("it shows as done", ["wait", "^> \\[x\\] Walk dog$"]);
  const ticked = [
    ["Buy milk", false],
    ["Walk dog", true],
    [LONG, false],
  ];
  await stored(ctx, app, "it is stored while the view is open", ticked);
  await step("space again", ["press", "Space"]);
  await step("it shows as open again", ["wait", "^> \\[ \\] Walk dog$"]);
  await stored(
    ctx,
    app,
    "that is stored too",
    ticked.map(([title]) => [title, false]),
  );
  await step("tick it off for good", ["press", "Space"]);
  await step("it shows as done once more", ["wait", "^> \\[x\\] Walk dog$"]);

  await step("make the terminal small", ["resize", "20", "6"]);
  await step("the view is redrawn, long lines cut", ["wait", "^up/down move, space…$"]);
  await step("down to the last one", ["press", "ArrowDown"]);
  await step("the list scrolls to it, its title cut", ["wait", "^> \\[ \\] Water the pla…$"]);
  await step("the first one made room", ["screen"], {
    includes: ["|   [x] Walk dog"],
    excludes: ["Buy milk"],
  });
  await step("make the terminal large again", ["resize", "80", "24"]);
  await step("the whole title is back", ["wait", `^> \\[ \\] ${LONG}$`]);
  await step("and so is the first todo", ["screen"], { includes: ["|   [ ] Buy milk"] });

  await step("leave", ["press", "q"]);
  await terminalIsBack(0);
  await stored(ctx, app, "leaving keeps what was ticked off", ticked);
  await once(ctx, app, "todo list shows it too", ["list"], {
    exit: 0,
    includes: [`out: 1. [ ] Buy milk\nout: 2. [x] Walk dog\nout: 3. [ ] ${LONG}`],
  });

  await open("open the view again");
  await step("the done one is still done", ["wait", "^  \\[x\\] Walk dog$"]);
  await step("interrupt it", ["press", "Ctrl-C"]);
  await terminalIsBack(130);
}
