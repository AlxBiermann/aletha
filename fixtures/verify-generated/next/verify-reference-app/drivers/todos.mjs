const ALERT = "Enter a todo first";

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** The texts of the list items, in the order the snapshot prints them. */
  const items = (out) => [...out.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((m) => m[1]);
  /** The text in the field "New todo", or "" when it is empty. */
  const field = (out) => {
    const line = /^\s*- textbox "New todo"[^\n]*$/m.exec(out);
    if (line === null) ctx.fail('the snapshot shows no textbox "New todo"');
    const text = /\[ref=\w+\]: (.*)$/.exec(line[0]);
    return text === null ? "" : text[1];
  };
  const expectItems = (out, expected, what) => {
    const got = items(out);
    if (JSON.stringify(got) !== JSON.stringify(expected)) {
      ctx.fail(`${what}: the list holds ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
    }
  };

  await web("open the app", ["open", app.url]);
  let page = await web("the list starts empty, without the alert", ["snapshot"], {
    includes: ['textbox "New todo"', 'button "Add"'],
    excludes: [ALERT, "listitem"],
  });

  await web("add with the field empty", ["click", 'role=button[name="Add"]']);
  page = await web("the alert is shown and nothing was added", ["snapshot"], {
    includes: [ALERT],
    excludes: ["listitem"],
  });

  await web("type a todo", ["fill", 'role=textbox[name="New todo"]', "Buy milk"]);
  await web("add it with the button", ["click", 'role=button[name="Add"]']);
  page = await web("the todo is listed and the alert is gone", ["snapshot"], {
    excludes: [ALERT],
  });
  expectItems(page.out, ["Buy milk"], "after adding Buy milk");
  if (field(page.out) !== "") ctx.fail(`the field still holds "${field(page.out)}" after the add`);

  await web("fill only blanks", ["fill", 'role=textbox[name="New todo"]', "   "]);
  await web("add the blanks", ["click", 'role=button[name="Add"]']);
  page = await web("the blanks are refused", ["snapshot"], { includes: [ALERT] });
  expectItems(page.out, ["Buy milk"], "after adding only blanks");

  await web("type a second todo", ["fill", 'role=textbox[name="New todo"]', "Walk the dog"]);
  await web("add it with Enter", ["press", "Enter"]);
  page = await web("both todos are listed in order, the alert is gone", ["snapshot"], {
    excludes: [ALERT],
  });
  expectItems(page.out, ["Buy milk", "Walk the dog"], "after adding Walk the dog with Enter");
  if (field(page.out) !== "") ctx.fail(`the field still holds "${field(page.out)}" after Enter`);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
