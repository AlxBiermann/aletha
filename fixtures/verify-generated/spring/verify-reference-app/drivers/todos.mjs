import { texts, web } from "../app.mjs";

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const REFUSAL = "Enter a todo first";

/** Asserts the whole list in order, the alerts and, where `field` is given, the field's text. */
async function expectTodos(ctx, label, { todos, alerts, field }) {
  const { out } = await web(ctx, label, ["snapshot"], { includes: ['heading "Todos"'] });
  const expected = { listitem: todos, alert: alerts };
  if (field !== undefined) expected.textbox = [field];
  for (const [role, want] of Object.entries(expected)) {
    const found = JSON.stringify(texts(ctx, out, role));
    if (found !== JSON.stringify(want)) {
      ctx.fail(`${label}: expected ${role} ${JSON.stringify(want)}, found ${found}`);
    }
  }
}

export default async function drive(ctx, app) {
  await web(ctx, "open the app", ["open", app.url]);
  await expectTodos(ctx, "the list starts empty", { todos: [], alerts: [], field: "" });

  await web(ctx, "add with an empty field", ["click", ADD]);
  await expectTodos(ctx, "an empty todo is refused", { todos: [], alerts: [REFUSAL], field: "" });
  await web(ctx, "save the refusal", ["screenshot", "--name", "todos-refused"]);

  await web(ctx, "type a todo", ["fill", FIELD, "Buy milk"]);
  await web(ctx, "add it with the button", ["click", ADD]);
  await expectTodos(ctx, "the todo is listed, the field empty, the alert gone", {
    todos: ["Buy milk"],
    alerts: [],
    field: "",
  });

  await web(ctx, "type only blanks", ["fill", FIELD, "   "]);
  await web(ctx, "submit them with Enter", ["press", "Enter"]);
  await expectTodos(ctx, "blanks are refused", { todos: ["Buy milk"], alerts: [REFUSAL] });

  await web(ctx, "type a todo with blanks around it", ["fill", FIELD, "  Call Ada  "]);
  await web(ctx, "submit it with Enter", ["press", "Enter"]);
  await expectTodos(ctx, "the second todo stands below the first", {
    todos: ["Buy milk", "Call Ada"],
    alerts: [],
    field: "",
  });
  // A snapshot trims every text. This selector matches the raw one: no row, no value, exit 1.
  await web(
    ctx,
    "the blanks around it are gone",
    ["style", "li:text-matches('^Call Ada$')", "display"],
    { includes: ["list-item"] },
  );
  await web(ctx, "save the list", ["screenshot", "--name", "todos-listed"]);

  await web(ctx, "reload the page", ["reload"]);
  await expectTodos(ctx, "the list starts over", { todos: [], alerts: [], field: "" });
  await web(ctx, "nothing was logged as an error", ["console", "error"], {
    includes: ["Errors: 0"],
  });
}
