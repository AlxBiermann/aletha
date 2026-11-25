const EMPTY = "Enter a todo first";

/** The todos of a snapshot, in the order the list shows them. */
function listed(snapshot) {
  return [...snapshot.matchAll(/^\s*- listitem [^:\n]*: (.+)$/gm)].map((match) => match[1]);
}

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const expectList = (snapshot, todos) => {
    const found = listed(snapshot.out);
    if (found.join("|") !== todos.join("|")) {
      ctx.fail(`the list holds [${found.join(", ")}], expected [${todos.join(", ")}]`);
    }
  };
  await web("open the app", ["open", app.url]);
  await web("the list starts empty", ["snapshot"], {
    includes: ['region "Todos"', 'textbox "New todo"', 'button "Add"'],
    excludes: ["listitem", EMPTY],
  });

  await web("add without a text", ["click", 'role=button[name="Add"]']);
  await web("the form asks for a text and adds nothing", ["snapshot"], {
    includes: ["alert [", EMPTY],
    excludes: ["listitem"],
  });
  await web("fill only spaces", ["fill", 'role=textbox[name="New todo"]', "   "]);
  await web("add them", ["click", 'role=button[name="Add"]']);
  await web("spaces are no todo either", ["snapshot"], {
    includes: [EMPTY],
    excludes: ["listitem"],
  });

  await web("name a todo", ["fill", 'role=textbox[name="New todo"]', "Buy milk"]);
  await web("submit it with Enter", ["press", "Enter"]);
  const first = await web("it is listed and the message is gone", ["snapshot"], {
    includes: ["Buy milk"],
    excludes: [EMPTY],
  });
  expectList(first, ["Buy milk"]);
  await web("add again without typing", ["click", 'role=button[name="Add"]']);
  const emptied = await web("the field was emptied: nothing is added twice", ["snapshot"], {
    includes: [EMPTY, "Buy milk"],
  });
  expectList(emptied, ["Buy milk"]);

  await web("name a second todo", ["fill", 'role=textbox[name="New todo"]', "Walk the dog"]);
  await web("add it with the button", ["click", 'role=button[name="Add"]']);
  const end = await web("both are listed, the new one last", ["snapshot"], {
    includes: ["Buy milk", "Walk the dog"],
    excludes: [EMPTY],
  });
  expectList(end, ["Buy milk", "Walk the dog"]);
  await web("keep the end state", ["screenshot", "--name", "todos"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });

  await web("open the app anew", ["open", app.url]);
  await web("a newly loaded page has an empty list again", ["snapshot"], {
    includes: ['region "Todos"'],
    excludes: ["listitem", "Buy milk", EMPTY],
  });
}
