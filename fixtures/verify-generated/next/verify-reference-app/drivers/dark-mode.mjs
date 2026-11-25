const BOX = 'checkbox "Dark mode"';
const CHECKED = 'checkbox "Dark mode" [checked]';
const TARGET = 'role=checkbox[name="Dark mode"]';

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("dark mode starts off", ["snapshot"], { includes: [BOX], excludes: [CHECKED] });
  await web("switch it on", ["click", TARGET]);
  await web("the box is checked", ["snapshot"], { includes: [CHECKED] });
  await web("keep the page for a reviewer", ["screenshot", "--name", "dark-mode-on"]);
  await web("switch it off", ["click", TARGET]);
  await web("the box is unchecked", ["snapshot"], { includes: [BOX], excludes: [CHECKED] });
  await web("switch it on again", ["click", TARGET]);
  await web("the box is checked again", ["snapshot"], { includes: [CHECKED] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });

  ctx.fail(
    "the journey ends here unproven: no action of aletha drive web loads the page again, so the " +
      "stored setting cannot be seen to survive, and a snapshot holds no colours, so the dark " +
      "page cannot be asserted",
  );
}
