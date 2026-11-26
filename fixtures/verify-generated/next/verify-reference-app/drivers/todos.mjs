// Drives the todo list: adding with Add and with Enter, the order of the list, and the error for
// an empty todo.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** The texts of the list items of a snapshot, in the order the page shows them. */
  const todoLines = (out) => [...out.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((m) => m[1]);
  const expectTodos = (out, want) => {
    const got = todoLines(out);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      ctx.fail(`the list holds ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    }
  };
  const expectFieldEmpty = (out) => {
    if (/^\s*- textbox "New todo"[^\n]*\]: /m.test(out)) {
      ctx.fail('the field "New todo" still holds text after the todo was added');
    }
  };
  const field = 'role=textbox[name="New todo"]';
  const error = "Enter a todo first";

  await web("open the app", ["open", app.url]);
  const start = await web("the list starts empty, without an error", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: [error],
  });
  expectTodos(start.out, []);

  await web("add with an empty field", ["click", 'role=button[name="Add"]']);
  const empty = await web("an empty todo is refused with an error", ["snapshot"], {
    includes: [error],
  });
  expectTodos(empty.out, []);

  await web("name a todo", ["fill", field, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  const first = await web("the todo is listed and the error is gone", ["snapshot"], {
    includes: ["Buy milk"],
    excludes: [error],
  });
  expectTodos(first.out, ["Buy milk"]);
  expectFieldEmpty(first.out);

  await web("type only blanks", ["fill", field, "   "]);
  await web("add them with Enter", ["press", "Enter"]);
  const blanks = await web("a todo of only blanks is refused with the error", ["snapshot"], {
    includes: [error],
  });
  expectTodos(blanks.out, ["Buy milk"]);

  await web("name a second todo", ["fill", field, "Walk the dog"]);
  await web("add it with the Add button", ["click", 'role=button[name="Add"]']);
  const second = await web("both todos are listed in the order added", ["snapshot"], {
    excludes: [error],
  });
  expectTodos(second.out, ["Buy milk", "Walk the dog"]);
  expectFieldEmpty(second.out);
  await web("screenshot the list", ["screenshot", "--name", "todos"], {
    includes: ["artifact: screenshot"],
  });

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
