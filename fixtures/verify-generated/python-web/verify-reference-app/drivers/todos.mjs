import { browser } from "../app.mjs";

const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';
const ALERT = "Enter a todo first";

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

/** Takes a snapshot and compares the text of every `role` element with the expected list. */
async function expectTexts(ctx, label, expected) {
  const { out } = await browser(ctx)(label, ["snapshot"]);
  for (const [role, want] of Object.entries(expected)) {
    const found = JSON.stringify(texts(ctx, out, role));
    if (found !== JSON.stringify(want)) {
      ctx.fail(`${label}: expected ${role} ${JSON.stringify(want)}, found ${found}`);
    }
  }
}

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the app", ["open", app.url]);
  await expectTexts(ctx, "the list starts empty", { listitem: [], textbox: [""], alert: [] });

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  await expectTexts(ctx, "typing adds nothing yet", { listitem: [], textbox: ["Buy milk"] });
  await web("add it with the button", ["click", ADD]);
  await expectTexts(ctx, "the todo is listed", {
    listitem: ["Buy milk"],
    textbox: [""],
    alert: [],
  });

  await web("submit the empty field", ["click", ADD]);
  await expectTexts(ctx, "an empty todo is refused", { listitem: ["Buy milk"], alert: [ALERT] });
  await web("screenshot the refusal", ["screenshot", "--name", "todos-refused"]);

  await web("name a second todo", ["fill", FIELD, "Walk the dog"]);
  await web("add it with Enter", ["press", "Enter"]);
  await expectTexts(ctx, "it is listed last and the message is gone", {
    listitem: ["Buy milk", "Walk the dog"],
    textbox: [""],
    alert: [],
  });
  await web("screenshot the list", ["screenshot", "--name", "todos-listed"]);

  await web("fill in blanks only", ["fill", FIELD, "   "]);
  await web("submit the blanks", ["press", "Enter"]);
  await expectTexts(ctx, "blanks are refused", {
    listitem: ["Buy milk", "Walk the dog"],
    alert: [ALERT],
  });

  await web("reload the page", ["reload"]);
  await expectTexts(ctx, "the list starts over", { listitem: [], textbox: [""], alert: [] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
