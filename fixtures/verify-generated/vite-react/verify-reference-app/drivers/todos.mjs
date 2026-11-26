// Drives the todo list: empty input is refused with an alert, Enter and Add append in order.
const ALERT = "- alert";
const ALERT_TEXT = "Enter a todo first";

/** The texts of the list items in a snapshot, in page order. */
function listItems(out) {
  return [...out.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((match) => match[1]);
}

/** The text in the field `New todo`, or "" when it is empty. */
function fieldText(ctx, out) {
  const line = out.match(/^\s*- textbox "New todo"(?: \[[^\]]+\])*(?:: (.*))?$/m);
  if (!line) ctx.fail('the snapshot holds no textbox "New todo"');
  return line[1] ?? "";
}

function expectItems(ctx, out, expected) {
  const items = listItems(out);
  if (JSON.stringify(items) !== JSON.stringify(expected)) {
    ctx.fail(`the list items are ${JSON.stringify(items)}, expected ${JSON.stringify(expected)}`);
  }
}

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("open the app", ["open", app.url]);
  const start = await web("the list starts empty, without an alert", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: [ALERT, ALERT_TEXT, "listitem"],
  });
  expectItems(ctx, start.out, []);

  await web("submit the empty field", ["click", 'role=button[name="Add"]']);
  const empty = await web("the alert is shown and nothing was added", ["snapshot"], {
    includes: [ALERT, ALERT_TEXT],
    excludes: ["listitem"],
  });
  expectItems(ctx, empty.out, []);

  await web("reload to clear the alert", ["reload"], { includes: ["ok: reload"] });
  await web("no alert after the reload", ["snapshot"], { excludes: [ALERT, ALERT_TEXT] });
  await web("fill only blanks", ["fill", 'role=textbox[name="New todo"]', "   "]);
  await web("submit the blanks", ["click", 'role=button[name="Add"]']);
  const blanks = await web("the alert is shown again and nothing was added", ["snapshot"], {
    includes: [ALERT, ALERT_TEXT],
    excludes: ["listitem"],
  });
  expectItems(ctx, blanks.out, []);

  await web("name a todo", ["fill", 'role=textbox[name="New todo"]', "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  const one = await web("the todo is listed, the field emptied, the alert gone", ["snapshot"], {
    excludes: [ALERT, ALERT_TEXT],
  });
  expectItems(ctx, one.out, ["Buy milk"]);
  const left = fieldText(ctx, one.out);
  if (left !== "") ctx.fail(`the field New todo still holds "${left}" after adding`);

  await web("name a second todo", ["fill", 'role=textbox[name="New todo"]', "Walk dog"]);
  await web("add it with the button", ["click", 'role=button[name="Add"]']);
  const two = await web("both todos are listed in the order of adding", ["snapshot"], {
    excludes: [ALERT, ALERT_TEXT],
  });
  expectItems(ctx, two.out, ["Buy milk", "Walk dog"]);
  const after = fieldText(ctx, two.out);
  if (after !== "") ctx.fail(`the field New todo still holds "${after}" after adding`);

  await web("screenshot of the two todos", ["screenshot", "--name", "todos-two"], {
    includes: ["todos-two.png"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
