import { browser, rendered } from "../app.mjs";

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

/** Fails unless the `role` elements of the snapshot `out` hold exactly the texts `expected`. */
function expectTexts(ctx, out, role, expected) {
  const found = JSON.stringify(texts(ctx, out, role));
  const wanted = JSON.stringify(expected);
  if (found !== wanted) ctx.fail(`${role} texts are ${found}, expected ${wanted}`);
}

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const REFUSED = "Enter a todo first";

export default async function drive(ctx, app) {
  const web = browser(ctx);

  await web("open the app", ["open", app.url]);
  const start = await rendered(web, "the page starts without todos", { excludes: [REFUSED] });
  expectTexts(ctx, start.out, "listitem", []);

  await web("type a todo", ["fill", FIELD, "Buy milk"]);
  await web("add it with the button", ["click", ADD]);
  const first = await web("the todo is listed and the field is empty", ["snapshot"], {
    excludes: [REFUSED],
  });
  expectTexts(ctx, first.out, "listitem", ["Buy milk"]);
  expectTexts(ctx, first.out, "textbox", [""]);

  await web("submit the empty field", ["click", ADD]);
  const empty = await web("an empty todo is refused", ["snapshot"]);
  expectTexts(ctx, empty.out, "alert", [REFUSED]);
  expectTexts(ctx, empty.out, "listitem", ["Buy milk"]);

  await web("type a second todo", ["fill", FIELD, "Call Ada"]);
  await web("add it with Enter", ["press", "Enter"]);
  const second = await web("it is listed last and the alert is gone", ["snapshot"], {
    excludes: [REFUSED],
  });
  expectTexts(ctx, second.out, "listitem", ["Buy milk", "Call Ada"]);
  expectTexts(ctx, second.out, "textbox", [""]);
  await web("keep a picture of the list", ["screenshot", "--name", "todos-added"]);

  await web("type only blanks", ["fill", FIELD, "   "]);
  await web("submit the blanks", ["press", "Enter"]);
  const blanks = await web("a blank todo is refused", ["snapshot"]);
  expectTexts(ctx, blanks.out, "alert", [REFUSED]);
  expectTexts(ctx, blanks.out, "listitem", ["Buy milk", "Call Ada"]);
  await web("keep a picture of the refusal", ["screenshot", "--name", "todos-refused"]);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
