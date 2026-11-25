// Drives the todo list: adding with Enter and with the button, trimming, and the refusal of an
// empty todo.
const ITEM = /^\s*- listitem \[ref=\w+\]: (.*)$/gm;
const EMPTY_FIELD = /^\s*- textbox "New todo"(?: \[\w+\])* \[ref=\w+\]$/m;
const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const REFUSAL = "Enter a todo first";

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  /** Takes a snapshot and fails unless the list holds exactly `todos`, in that order. */
  const listIs = async (label, todos, expect = {}) => {
    const { out } = await web(label, ["snapshot"], expect);
    const listed = [...out.matchAll(ITEM)].map((match) => match[1]);
    if (listed.join("\n") !== todos.join("\n")) {
      ctx.fail(`${label}: the list holds [${listed.join(", ")}], expected [${todos.join(", ")}]`);
    }
    return out;
  };
  const fieldIsEmpty = (label, out) => {
    if (!EMPTY_FIELD.test(out)) ctx.fail(`${label}: the field "New todo" still holds text`);
  };

  await web("attach to the app", ["attach", app.url]);
  await listIs("the list starts empty", [], { excludes: [REFUSAL] });

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  fieldIsEmpty(
    "after Enter",
    await listIs("the todo is listed", ["Buy milk"], { excludes: [REFUSAL] }),
  );

  await web("name a second todo with blanks around it", ["fill", FIELD, "  Walk the dog  "]);
  await web("add it with the button", ["click", ADD]);
  fieldIsEmpty(
    "after Add",
    await listIs("it is listed last and without the blanks", ["Buy milk", "Walk the dog"]),
  );

  await web("add with an empty field", ["click", ADD]);
  await listIs("nothing was added and the refusal shows", ["Buy milk", "Walk the dog"], {
    includes: [REFUSAL],
  });

  await web("name a todo of blanks only", ["fill", FIELD, "   "]);
  await web("add it", ["click", ADD]);
  await listIs("nothing was added and the refusal stays", ["Buy milk", "Walk the dog"], {
    includes: [REFUSAL],
  });

  await web("name a third todo", ["fill", FIELD, "Read"]);
  await web("add it with Enter", ["press", "Enter"]);
  await listIs("it is listed and the refusal is gone", ["Buy milk", "Walk the dog", "Read"], {
    excludes: [REFUSAL],
  });

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  await web("keep the end state as a picture", ["screenshot", "--name", "todos"]);
}
