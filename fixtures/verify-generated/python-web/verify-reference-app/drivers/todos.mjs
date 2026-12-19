export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const field = 'role=textbox[name="New todo"]';
  const add = 'role=button[name="Add"]';
  const error = "Enter a todo first";

  /** The texts of the todo list, in the order the page shows them, and the text left in the field. */
  const read = async (label, expect = {}) => {
    const { out } = await web(label, ["snapshot"], expect);
    const items = [...out.matchAll(/^\s*- listitem \[ref=\w+\](?: \[[^\]]+\])*: (.*)$/gm)].map(
      (match) => match[1],
    );
    const box = /^\s*- textbox "New todo"(?: \[[^\]]+\])*(?::\s*(.*))?$/m.exec(out);
    if (!box) ctx.fail(`${label}: the snapshot holds no textbox "New todo"`);
    return { items, field: box[1] ?? "" };
  };
  const expectState = (label, state, items, field = "") => {
    if (JSON.stringify(state.items) !== JSON.stringify(items)) {
      ctx.fail(`${label}: expected the todos ${JSON.stringify(items)}, got ${JSON.stringify(state.items)}`);
    }
    if (state.field !== field) {
      ctx.fail(`${label}: expected the field to hold ${JSON.stringify(field)}, got ${JSON.stringify(state.field)}`);
    }
  };

  await web("open the app", ["open", app.url]);
  expectState("the list starts empty", await read("the list starts empty", { excludes: [error] }), []);

  await web("type only blanks", ["fill", field, "   "]);
  await web("submit them", ["click", add]);
  expectState(
    "blanks are refused",
    await read("blanks are refused", { includes: [`alert`, error] }),
    [],
    "",
  );

  await web("name a todo", ["fill", field, "Buy milk"]);
  await web("add it with the button", ["click", add]);
  expectState(
    "the todo is listed and the field is empty",
    await read("the todo is listed, the field is empty, the alert is gone", { excludes: [error] }),
    ["Buy milk"],
  );

  await web("submit the empty field", ["click", add]);
  expectState(
    "an empty field is refused",
    await read("an empty field is refused", { includes: [error] }),
    ["Buy milk"],
  );

  await web("name a second todo", ["fill", field, "Walk the dog"]);
  await web("add it with Enter", ["press", "Enter"]);
  expectState(
    "both todos are listed in the order they were added",
    await read("both todos are listed, the alert is gone", { excludes: [error] }),
    ["Buy milk", "Walk the dog"],
  );
  await web("screenshot the list", ["screenshot", "--name", "todos-added"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
