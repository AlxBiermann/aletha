import { browser, texts } from "../app.mjs";

const ERROR = "Enter a todo first";
const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts the whole list, in order, and whether the error is on screen; resolves to the snapshot. */
  async function shows(label, todos, error) {
    const { out } = await web(label, ["snapshot"], {
      includes: ['heading "Todos"', ...(error ? [ERROR] : [])],
      excludes: error ? [] : [ERROR],
    });
    const listed = JSON.stringify(texts(ctx, out, "listitem"));
    if (listed !== JSON.stringify(todos)) {
      ctx.fail(`${label}: expected the todos ${JSON.stringify(todos)}, the page lists ${listed}`);
    }
    return out;
  }

  /** Asserts that the field `New todo` holds nothing. */
  function fieldIsEmpty(out) {
    const fields = JSON.stringify(texts(ctx, out, "textbox"));
    if (fields !== '[""]') ctx.fail(`expected one empty text field, the page has ${fields}`);
  }

  await web("open the app", ["open", app.url]);
  await shows("the list starts empty, without an error", [], false);

  await web("add with an empty field", ["click", ADD]);
  await shows("an empty todo is refused with an error", [], true);

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  fieldIsEmpty(await shows("the todo is listed and the error is gone", ["Buy milk"], false));

  await web("name a todo of blanks", ["fill", FIELD, "   "]);
  await web("add the blanks", ["click", ADD]);
  await shows("blanks are refused with an error", ["Buy milk"], true);

  await web("name a second todo", ["fill", FIELD, "Walk the dog"]);
  await web("add it with the button", ["click", ADD]);
  fieldIsEmpty(
    await shows("the second todo comes last", ["Buy milk", "Walk the dog"], false),
  );
  await web("picture of the list", ["screenshot", "--name", "todos-two"]);

  await web("load the page again", ["reload"]);
  await shows("the list starts over", [], false);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
