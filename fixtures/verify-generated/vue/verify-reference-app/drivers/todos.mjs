import { deepStrictEqual } from "node:assert";

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const input = 'role=textbox[name="New todo"]';
  const add = ["click", 'role=button[name="Add"]'];
  async function checkList(rows, invalid = false) {
    const { out } = await web("check the list and validation", ["snapshot"], {
      includes: ['region "Todos"', 'textbox "New todo"', "- list"],
      excludes: invalid ? [] : ["- alert", "Enter a todo first"],
    });
    const items = out.match(/- listitem\b.*/g) ?? [];
    deepStrictEqual(
      items.map((line) => line.replace(/^- listitem \[ref=\w+\]: /, "")),
      rows,
    );
    if (invalid && !/- alert \[ref=\w+\]: Enter a todo first$/m.test(out)) {
      ctx.fail("missing todo alert");
    }
    if (!invalid && !/^\s*- textbox "New todo" [^:\n]+$/m.test(out)) {
      ctx.fail("expected an empty New todo field");
    }
  }

  await web("open the app", ["open", app.url]);
  await checkList([]);
  await web("submit an empty field", add);
  await checkList([], true);
  await web("type the first task", ["fill", input, "Buy bread"]);
  await web("click Add", add);
  await checkList(["Buy bread"]);
  await web("type only spaces", ["fill", input, "   "]);
  await web("submit spaces", ["press", "Enter"]);
  await checkList(["Buy bread"], true);
  await web("type the second task", ["fill", input, "Make soup"]);
  await web("submit with Enter", ["press", "Enter"]);
  await checkList(["Buy bread", "Make soup"]);
  await web("capture the ordered list", ["screenshot", "--name", "todos"]);
  await web("reload the page", ["reload"]);
  await checkList([]);
  await web("check for browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
