const EMPTY = "Enter a todo first";
const FIELD = 'role=textbox[name="New todo"]';
const ADD = 'role=button[name="Add"]';

/** The todos of a snapshot, in the order the list shows them. */
function listed(snapshot) {
  return [...snapshot.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((match) => match[1]);
}

/** The text in the field "New todo" of a snapshot; "" when the field's line carries none. */
function fieldText(snapshot) {
  const line = /^\s*- textbox "New todo"[^:\n]*?(?:: (.*))?$/m.exec(snapshot);
  return line === null ? null : (line[1] ?? "");
}

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** Fails unless the snapshot holds exactly `todos` in this order and `field` in the field. */
  const expectState = (snapshot, todos, field) => {
    const found = listed(snapshot.out);
    if (found.join("|") !== todos.join("|")) {
      ctx.fail(`the list holds [${found.join(", ")}], expected [${todos.join(", ")}]`);
    }
    const text = fieldText(snapshot.out);
    if (text !== field) ctx.fail(`the field holds ${JSON.stringify(text)}, expected "${field}"`);
  };

  await web("open the app", ["open", app.url]);
  const start = await web("the list starts empty", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: [EMPTY],
  });
  expectState(start, [], "");

  await web("add without a text", ["click", ADD]);
  const refused = await web("the form asks for a text and adds nothing", ["snapshot"], {
    includes: [EMPTY],
  });
  expectState(refused, [], "");

  await web("name a todo", ["fill", FIELD, "Buy milk"]);
  const typed = await web("the text is in the field, not in the list", ["snapshot"], {
    includes: [EMPTY],
  });
  expectState(typed, [], "Buy milk");
  await web("submit it with Enter", ["press", "Enter"]);
  const first = await web("it is listed, the message is gone, the field is empty", ["snapshot"], {
    excludes: [EMPTY],
  });
  expectState(first, ["Buy milk"], "");

  await web("fill only spaces", ["fill", FIELD, "   "]);
  await web("add them", ["click", ADD]);
  const spaces = await web("spaces are no todo: the message is back", ["snapshot"], {
    includes: [EMPTY],
  });
  expectState(spaces, ["Buy milk"], "");

  await web("name a second todo", ["fill", FIELD, "Walk the dog"]);
  await web("add it with the button", ["click", ADD]);
  const end = await web("both are listed, the new one last", ["snapshot"], { excludes: [EMPTY] });
  expectState(end, ["Buy milk", "Walk the dog"], "");
  await web("keep the end state", ["screenshot", "--name", "todos"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
