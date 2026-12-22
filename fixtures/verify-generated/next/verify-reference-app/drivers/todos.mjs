// Drives the todo list: adding with the button and with Enter, the refusal of an empty todo, and
// the list starting over with the page.
import { browser } from "../app.mjs";

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const REFUSAL = "Enter a todo first";

const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

/** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
function texts(ctx, out, role) {
  const rows = [];
  for (const line of out.trimEnd().split("\n")) {
    if (/^ *- \/[a-z-]+: /.test(line)) continue; // a property, such as a link's `/url`
    const element = LINE.exec(line);
    if (!element) return ctx.fail(`cannot read the snapshot line: ${line}`);
    const [, { length: depth }, , name, text = ""] = element;
    for (const row of rows) {
      row.open &&= depth > row.depth;
      if (row.open && text) row.texts.push(text);
    }
    if (name === role) rows.push({ depth, open: true, texts: text ? [text] : [] });
  }
  return rows.map((row) => row.texts.join(" "));
}

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts the whole list, and whether the page shows the refusal. Resolves to the snapshot. */
  async function shows(label, todos, { refused }) {
    const { out } = await web(label, ["snapshot"], {
      [refused ? "includes" : "excludes"]: [REFUSAL],
    });
    const listed = texts(ctx, out, "listitem");
    if (JSON.stringify(listed) !== JSON.stringify(todos)) {
      ctx.fail(`${label}: the list is ${JSON.stringify(listed)}, not ${JSON.stringify(todos)}`);
    }
    return out;
  }

  function fieldIsEmpty(out) {
    const fields = texts(ctx, out, "textbox");
    if (fields.length !== 1 || fields[0] !== "") {
      ctx.fail(`the field is not empty after adding: ${JSON.stringify(fields)}`);
    }
  }

  await web("open the app", ["open", app.url]);
  await shows("the list starts empty", [], { refused: false });

  await web("add with an empty field", ["click", ADD]);
  await shows("an empty todo is refused", [], { refused: true });

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with the button", ["click", ADD]);
  fieldIsEmpty(await shows("it is listed, the refusal is gone", ["Buy milk"], { refused: false }));

  await web("type only blanks", ["fill", FIELD, "   "]);
  await web("submit them with Enter", ["press", "Enter"]);
  await shows("blanks are refused, the list is unchanged", ["Buy milk"], { refused: true });
  await web("show the refusal to a reviewer", ["screenshot", "--name", "todos-refused"]);

  await web("name a todo with blanks around it", ["fill", FIELD, "  Call home  "]);
  await web("add it with Enter", ["press", "Enter"]);
  const added = await shows("it is listed last", ["Buy milk", "Call home"], { refused: false });
  fieldIsEmpty(added);
  // A snapshot trims every text; XPath compares the text node as it is.
  await web("it is stored without the blanks", [
    "style",
    'xpath=//li[text()="Call home"]',
    "display",
  ]);
  await web("show the list to a reviewer", ["screenshot", "--name", "todos-added"]);

  await web("load the page again", ["reload"]);
  await shows("the list starts over", [], { refused: false });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
