// Driver of features/dark-mode.md: switches dark mode on. It cannot pass yet: the journey ends
// with a reload of the page and a look at its colours, and `aletha drive web` can do neither.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("dark mode starts switched off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });
  await web("keep the light page as a picture", ["screenshot", "--name", "dark-mode-off"]);
  await web("switch dark mode on", ["click", 'role=checkbox[name="Dark mode"]']);
  await web("the checkbox is checked", ["snapshot"], {
    includes: ['checkbox "Dark mode" [checked]'],
  });
  await web("keep the dark page as a picture", ["screenshot", "--name", "dark-mode-on"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  ctx.fail(
    "the rest of the journey cannot be driven: aletha drive web has no action that loads the page again, so nothing shows that dark mode survives a reload, and a snapshot holds no colours, so that the page turned dark is only in the screenshot dark-mode-on.png",
  );
}
