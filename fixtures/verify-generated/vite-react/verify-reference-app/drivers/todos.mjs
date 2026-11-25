// Driver of features/todos.md: adds todos with Enter and with the Add button, checks that an
// empty one is refused, and opens the page again to see the list start over.

/** The texts of the list items in a snapshot, in the order of the page. */
function listItems(snapshot) {
  return [...snapshot.matchAll(/^\s*- listitem \[ref=\w+\]: (.*)$/gm)].map((match) => match[1]);
}

/** The text in the input `New todo` as a snapshot prints it; empty when it prints none. */
function inputText(snapshot) {
  return /^\s*- textbox "New todo"[^:\n]*: (.*)$/m.exec(snapshot)?.[1] ?? "";
}

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** Fails unless the list holds exactly `todos`, in this order, and the input holds `input`. */
  const expectState = async (label, { todos, input }) => {
    const { out } = await web(label, ["snapshot"]);
    const seen = `todos [${listItems(out).join(" | ")}], input "${inputText(out)}"`;
    const expected = `todos [${todos.join(" | ")}], input "${input}"`;
    if (seen !== expected) ctx.fail(`${label}: expected ${expected}, got ${seen}`);
  };

  await web("open the app", ["open", app.url]);
  await web("the list starts empty, without a message", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: ["listitem", "Enter a todo first"],
  });

  await web("click Add with an empty input", ["click", 'role=button[name="Add"]']);
  await web("the app asks for a todo and adds nothing", ["snapshot"], {
    includes: ["Enter a todo first"],
    excludes: ["listitem"],
  });

  await web("name a todo", ["fill", 'role=textbox[name="New todo"]', "Buy milk"]);
  await expectState("the text is in the input, not in the list", {
    todos: [],
    input: "Buy milk",
  });
  await web("add it with Enter", ["press", "Enter"]);
  await web("the message is gone", ["snapshot"], { excludes: ["Enter a todo first"] });
  await expectState("the todo is in the list and the input is empty again", {
    todos: ["Buy milk"],
    input: "",
  });

  await web("try a todo of blanks only", ["fill", 'role=textbox[name="New todo"]', "   "]);
  await web("submit it with Enter", ["press", "Enter"]);
  await web("the app asks for a todo again", ["snapshot"], { includes: ["Enter a todo first"] });
  await expectState("the blanks were not added", { todos: ["Buy milk"], input: "" });

  await web("name a second todo", ["fill", 'role=textbox[name="New todo"]', "Walk the dog"]);
  await web("add it with the button", ["click", 'role=button[name="Add"]']);
  await web("the message is gone again", ["snapshot"], { excludes: ["Enter a todo first"] });
  await expectState("the second todo comes after the first", {
    todos: ["Buy milk", "Walk the dog"],
    input: "",
  });

  await web("keep the end state as a picture", ["screenshot", "--name", "todos"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });

  await web("open the page again", ["open", app.url]);
  await web("the list starts over, empty", ["snapshot"], {
    includes: ['textbox "New todo"'],
    excludes: ["listitem", "Buy milk", "Walk the dog"],
  });
}
