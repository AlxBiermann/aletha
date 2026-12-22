import { browser } from "../app.mjs";

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const REFUSAL = "Enter a todo first";

const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

/** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
export function texts(ctx, out, role) {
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

  /** Takes a snapshot and compares every element of each role in `expected` with its list of texts. */
  const shows = async (label, expected) => {
    const { out } = await web(label, ["snapshot"]);
    for (const [role, want] of Object.entries(expected)) {
      const got = texts(ctx, out, role);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        ctx.fail(`${label}: ${role} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      }
    }
  };

  await web("open the app", ["open", app.url]);
  await shows("no todo and no refusal at first", { listitem: [], alert: [], textbox: [""] });

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with Enter", ["press", "Enter"]);
  await shows("it is listed and the field is empty", {
    listitem: ["Buy milk"],
    alert: [],
    textbox: [""],
  });

  await web("name a todo with blanks around it", ["fill", FIELD, "  Call Ada  "]);
  await web("add it with the button", ["click", ADD]);
  await shows("it is listed last and the field is empty", {
    listitem: ["Buy milk", "Call Ada"],
    alert: [],
    textbox: [""],
  });
  // A snapshot trims every text; XPath compares the text of the element as the page holds it.
  await web("the blanks around it are gone", ["style", 'xpath=//li[text()="Call Ada"]', "display"]);
  await web("save the list for a reviewer", ["screenshot", "--name", "todos-listed"]);

  await web("add the empty field", ["click", ADD]);
  await shows("it is refused and nothing is added", {
    listitem: ["Buy milk", "Call Ada"],
    alert: [REFUSAL],
  });
  await web("save the refusal for a reviewer", ["screenshot", "--name", "todos-refused"]);

  await web("name another todo", ["fill", FIELD, "Pay rent"]);
  await web("add it", ["press", "Enter"]);
  await shows("it is listed and the refusal is gone", {
    listitem: ["Buy milk", "Call Ada", "Pay rent"],
    alert: [],
    textbox: [""],
  });

  await web("type only blanks", ["fill", FIELD, "   "]);
  await web("add them", ["press", "Enter"]);
  await shows("they are refused and nothing is added", {
    listitem: ["Buy milk", "Call Ada", "Pay rent"],
    alert: [REFUSAL],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });

  await web("load the page again", ["reload"]);
  await shows("the list starts over", { listitem: [], alert: [], textbox: [""] });
}
