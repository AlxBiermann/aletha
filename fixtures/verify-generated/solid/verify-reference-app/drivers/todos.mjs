export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const add = 'role=button[name="Add"]';
  const field = 'role=textbox[name="New todo"]';
  const error = "Enter a todo first";

  async function checkForm(label, expected, invalid = false) {
    const { out } = await web(label, ["snapshot"], {
      includes: invalid ? ["alert", error] : ['textbox "New todo"'],
      excludes: invalid ? [] : ["alert", error],
    });
    if (!/^\s*- textbox "New todo"(?: \[\w+\])* \[ref=\w+\]$/m.test(out)) {
      ctx.fail("expected an empty New todo field");
    }
    const rows = [...out.matchAll(/^\s*- listitem\b(.*)$/gm)].map((match) =>
      match[1].replace(/^ \[ref=\w+\]: /, ""),
    );
    if (rows.length !== expected.length || rows.some((row, i) => row !== expected[i])) {
      ctx.fail(`expected ${JSON.stringify(expected)}, saw ${JSON.stringify(rows)}`);
    }
  }

  await web("open the app", ["open", app.url]);
  await checkForm("empty form without an error", []);
  await web("submit an empty task", ["click", add]);
  await checkForm("show the alert without adding a row", [], true);
  await web("capture validation", ["screenshot", "--name", "empty-task"]);
  await web("enter a task", ["fill", field, "Buy pears"]);
  await web("add the first task", ["click", add]);
  await checkForm("clear the field and the alert", ["Buy pears"]);
  await web("enter another task", ["fill", field, "Bake bread"]);
  await web("submit from the keyboard", ["press", "Enter"]);
  await checkForm("append the second row", ["Buy pears", "Bake bread"]);
  await web("capture both rows", ["screenshot", "--name", "two-tasks"]);
  await web("reload the page", ["reload"]);
  await checkForm("clear both rows on reload", []);
  await web("no browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
