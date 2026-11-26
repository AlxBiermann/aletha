// Driver of the feature todos: attaches to the running app and adds todos through the form.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // The texts of the list's items, in the order the snapshot prints them.
  const items = (out) => [...out.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((m) => m[1]);
  // The field's line carries its text after `: `, and nothing when it is empty.
  const fieldHasText = (out) => /- textbox "New todo"(?: \[[^\]]+\])*: /.test(out);
  const expectItems = (label, out, expected) => {
    const found = items(out);
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
      ctx.fail(`${label}: the list holds ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`);
    }
  };
  const field = 'role=textbox[name="New todo"]';
  const add = 'role=button[name="Add"]';

  await web("attach to the app", ["attach", app.url]);
  const start = await web("the list starts empty, without an alert", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: ["alert", "Enter a todo first"],
  });
  expectItems("before anything was added", start.out, []);

  await web("add with an empty field", ["click", add]);
  const empty = await web("an alert asks for a todo", ["snapshot"], {
    includes: ["alert", "Enter a todo first"],
  });
  expectItems("after adding an empty field", empty.out, []);

  await web("name a todo", ["fill", field, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  const first = await web("the todo is listed and the alert is gone", ["snapshot"], {
    excludes: ["alert", "Enter a todo first"],
  });
  expectItems("after the first todo", first.out, ["Buy milk"]);
  if (fieldHasText(first.out)) ctx.fail("the field still holds text after the todo was added");

  await web("name a second todo", ["fill", field, "Call the plumber"]);
  await web("add it with the button", ["click", add]);
  const second = await web("both todos are listed, in the order they were added", ["snapshot"]);
  expectItems("after the second todo", second.out, ["Buy milk", "Call the plumber"]);
  if (fieldHasText(second.out)) ctx.fail("the field still holds text after the todo was added");

  await web("capture the list", ["screenshot", "--name", "todos-added"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
