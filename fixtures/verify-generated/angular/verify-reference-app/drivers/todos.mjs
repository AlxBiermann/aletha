export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], {
      label,
      ...expect,
    });
  await web("open the app", ["open", app.url]);
  const field = 'role=textbox[name="New todo"]';
  const add = 'role=button[name="Add"]';
  async function rows(expected) {
    const { out } = await web("check list and form", ["snapshot"], {
      includes: ['textbox "New todo"', "- list"],
      excludes: ["- alert"],
    });
    if (/textbox "New todo".*\]:/.test(out)) ctx.fail("New todo did not clear");
    const items = out
      .split("\n")
      .filter((line) => /^\s*- listitem\b/.test(line));
    if (
      items.length !== expected.length ||
      items.some((line, i) => !line.endsWith(`]: ${expected[i]}`))
    ) {
      ctx.fail(
        `expected rows: ${expected.join(", ")}; got ${items.join(", ")}`,
      );
    }
  }

  await rows([]);
  await web("type spaces", ["fill", field, "   "]);
  await web("submit spaces", ["click", add]);
  await web("reject blank task", ["snapshot"], {
    includes: ["- alert", "Enter a todo first"],
    excludes: ["- listitem"],
  });
  await web("type first task", ["fill", field, "Buy pears"]);
  await web("add first task", ["click", add]);
  await rows(["Buy pears"]);
  await web("type second task", ["fill", field, "Bake tart"]);
  await web("submit with Enter", ["press", "Enter"]);
  await rows(["Buy pears", "Bake tart"]);
  await web("reload", ["reload"]);
  await rows([]);
  await web("no browser errors", ["console", "error"], {
    includes: ["Errors: 0"],
  });
}
