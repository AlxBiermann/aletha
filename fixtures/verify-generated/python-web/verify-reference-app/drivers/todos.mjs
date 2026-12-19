// Todos: an empty or blank todo shows the alert and adds nothing; a todo is added with Enter or
// the Add button, at the end of the list, the field is emptied and the alert hidden again.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const alert = "Enter a todo first";

  // Every todo in page order; a listitem without text reads as "" so an empty row is not skipped.
  const todos = (out) =>
    [...out.matchAll(/^\s*- listitem \[ref=\w+\](?:: (.*))?$/gm)].map((m) => m[1] ?? "");
  // The text of the "New todo" field, "" when it is empty.
  const field = (out) => {
    const line = /^\s*- textbox "New todo"(?: \[[^\]]+\])*(?:: (.*))?$/m.exec(out);
    if (!line) ctx.fail('the snapshot holds no textbox "New todo"');
    return line[1] ?? "";
  };
  // `added`: a todo was just added, so the field must be empty again. After a refused submit the
  // field keeps what was typed, and blanks print as no text, so it is not compared there.
  const expectState = async (label, { items, alertShown, added = false }) => {
    const { out } = await web(label, ["snapshot"], alertShown ? { includes: [alert] } : { excludes: [alert] });
    const listed = todos(out);
    if (JSON.stringify(listed) !== JSON.stringify(items)) {
      ctx.fail(`${label}: expected the todos ${JSON.stringify(items)}, the page lists ${JSON.stringify(listed)}`);
    }
    if (added && field(out) !== "") ctx.fail(`${label}: the field "New todo" still holds "${field(out)}"`);
  };

  await web("open the app", ["open", app.url]);
  await expectState("the list starts empty, without the alert", { items: [], alertShown: false });

  await web("submit the empty field", ["click", 'role=button[name="Add"]']);
  await expectState("an empty todo shows the alert and adds nothing", { items: [], alertShown: true });

  await web("name a todo", ["fill", 'role=textbox[name="New todo"]', "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  await expectState("the todo is listed, the field emptied, the alert gone", {
    items: ["Buy milk"],
    alertShown: false,
    added: true,
  });

  await web("type only blanks", ["fill", 'role=textbox[name="New todo"]', "   "]);
  await web("submit the blanks", ["click", 'role=button[name="Add"]']);
  await expectState("a blank todo shows the alert and adds nothing", {
    items: ["Buy milk"],
    alertShown: true,
  });

  await web("name a second todo", ["fill", 'role=textbox[name="New todo"]', "Walk the dog"]);
  await web("add it with the button", ["click", 'role=button[name="Add"]']);
  await expectState("the second todo is listed after the first, the alert gone", {
    items: ["Buy milk", "Walk the dog"],
    alertShown: false,
    added: true,
  });
  await web("screenshot the list", ["screenshot", "--name", "todos"], { includes: ["artifact: screenshot"] });

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
