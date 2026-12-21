import { browser } from "../app.mjs";

const EMPTY = "Enter a todo first";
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
  const field = 'role=textbox[name="New todo"]';
  const add = 'role=button[name="Add"]';

  /** Takes a snapshot and compares every element of each given role with the texts it must hold. */
  const shows = async (label, expected) => {
    const { out } = await web(label, ["snapshot"], { includes: ['textbox "New todo"'] });
    for (const [role, wanted] of Object.entries(expected)) {
      const found = JSON.stringify(texts(ctx, out, role));
      if (found !== JSON.stringify(wanted)) {
        ctx.fail(`${label}: expected ${role} ${JSON.stringify(wanted)}, found ${found}`);
      }
    }
  };

  await web("open the app", ["open", app.url]);
  await shows("the list starts empty, without an error", { listitem: [], alert: [] });

  await web("add with an empty field", ["click", add]);
  await shows("an empty todo is refused", { listitem: [], alert: [EMPTY] });

  await web("name a todo with blanks around it", ["fill", field, "  Buy milk  "]);
  await web("add it with the button", ["click", add]);
  await shows("it is listed, the error is gone and the field is empty", {
    listitem: ["Buy milk"],
    alert: [],
    textbox: [""],
  });
  // A snapshot trims every text; this XPath matches only the item's exact text.
  await web(
    "the listed todo has no blanks around it",
    ["style", 'xpath=//ul[@id="todos"]/li[text()="Buy milk"]', "display"],
    { includes: ["list-item"] },
  );

  await web("type blanks only", ["fill", field, "   "]);
  await web("submit them with Enter", ["press", "Enter"]);
  await shows("blanks are refused", { listitem: ["Buy milk"], alert: [EMPTY] });
  await web("keep the refused state", ["screenshot", "--name", "todo-refused"]);

  await web("name a second todo", ["fill", field, "Call the bank"]);
  await web("add it with Enter", ["press", "Enter"]);
  await shows("it is listed after the first", {
    listitem: ["Buy milk", "Call the bank"],
    alert: [],
    textbox: [""],
  });
  await web("keep the list", ["screenshot", "--name", "todo-list"]);

  await web("load the page again", ["reload"]);
  await shows("the list starts over", { listitem: [], alert: [] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
