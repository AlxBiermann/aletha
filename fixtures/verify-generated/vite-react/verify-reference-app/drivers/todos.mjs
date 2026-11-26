// Drives the todo list: an empty todo is refused with an alert, todos are added with the Add
// button and with Enter, in the order they were added, and the field is emptied after each add.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const field = 'role=textbox[name="New todo"]';
  const add = 'role=button[name="Add"]';
  // The alert's line is `- alert [ref=…]: Enter a todo first`; its text is asserted, never the ref.
  const ALERT = "Enter a todo first";

  /** The texts of the list's items, in the order the page shows them. */
  const items = (out) => [...out.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((m) => m[1]);
  const expectItems = (out, want, when) => {
    const got = items(out);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      ctx.fail(`${when}: the list holds ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    }
  };

  await web("open the app", ["open", app.url]);
  const empty = await web("the list starts empty, without an alert", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: ["listitem", "Enter a todo first"],
  });
  expectItems(empty.out, [], "before anything was added");

  await web("add with the field empty", ["click", add]);
  await web("the empty todo is refused with an alert", ["snapshot"], {
    includes: [ALERT],
    excludes: ["listitem"],
  });

  await web("type blanks only", ["fill", field, "   "]);
  await web("add the blanks", ["click", add]);
  await web("blanks only are refused as well", ["snapshot"], {
    includes: [ALERT],
    excludes: ["listitem"],
  });

  await web("name the first todo", ["fill", field, "Buy milk"]);
  await web("add it with the Add button", ["click", add]);
  const first = await web("the first todo is listed, the field is empty, the alert gone", ["snapshot"], {
    includes: ["listitem", "Buy milk"],
    excludes: [ALERT],
  });
  expectItems(first.out, ["Buy milk"], "after the first add");
  if (!/^\s*- textbox "New todo"(?: \[active\])? \[ref=\w+\]$/m.test(first.out)) {
    ctx.fail("after the first add the field still holds text");
  }

  await web("name the second todo", ["fill", field, "Walk the dog"]);
  await web("add it with Enter", ["press", "Enter"]);
  const second = await web("both todos are listed in the order they were added", ["snapshot"], {
    includes: ["Buy milk", "Walk the dog"],
    excludes: ["Enter a todo first"],
  });
  expectItems(second.out, ["Buy milk", "Walk the dog"], "after the second add");
  if (!/^\s*- textbox "New todo"(?: \[active\])? \[ref=\w+\]$/m.test(second.out)) {
    ctx.fail("after the second add the field still holds text");
  }

  await web("show the list", ["screenshot", "--name", "todos-two"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
