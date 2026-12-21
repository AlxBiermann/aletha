import { attach, texts } from "../app.mjs";

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const ALERT = "Enter a todo first";

export default async function drive(ctx, app) {
  const web = await attach(ctx, app);
  /** Compares the whole list, the field's text and the alert with what must be there. */
  const shows = async (label, expected) => {
    const { out } = await web(label, ["snapshot"]);
    const actual = {
      todos: texts(ctx, out, "listitem"),
      field: texts(ctx, out, "textbox"),
      alert: texts(ctx, out, "alert"),
    };
    const [want, got] = [JSON.stringify(expected), JSON.stringify(actual)];
    if (got !== want) ctx.fail(`${label}: expected ${want}, got ${got}`);
  };

  await shows("the list starts empty, without an alert", { todos: [], field: [""], alert: [] });

  await web("add with an empty field", ["click", ADD]);
  await shows("the alert asks for a todo", { todos: [], field: [""], alert: [ALERT] });
  await web("keep a picture of the alert", ["screenshot", "--name", "todos-alert"]);

  await web("type a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  await shows("Enter added it and took the alert away", {
    todos: ["Buy milk"],
    field: [""],
    alert: [],
  });

  await web("type only blanks", ["fill", FIELD, "   "]);
  await web("add them", ["click", ADD]);
  await shows("blanks are no todo", { todos: ["Buy milk"], field: [""], alert: [ALERT] });

  await web("type a todo with blanks around it", ["fill", FIELD, "  Walk dog  "]);
  await web("add it with the button", ["click", ADD]);
  await shows("Add put it at the end of the list", {
    todos: ["Buy milk", "Walk dog"],
    field: [""],
    alert: [],
  });
  // A snapshot trims every text; an XPath comparison sees the text as the page holds it.
  await web("it was added without the blanks", [
    "style",
    'xpath=//li[text()="Walk dog"]',
    "display",
  ]);
  await web("keep a picture of the list", ["screenshot", "--name", "todos-list"]);

  await web("load the page again", ["reload"]);
  await shows("the list starts over", { todos: [], field: [""], alert: [] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
