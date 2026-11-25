const BOX = 'checkbox "Dark mode"';
const CHECKED = 'checkbox "Dark mode" [checked]';

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("dark mode starts off", ["snapshot"], { includes: [BOX], excludes: [CHECKED] });
  await web("switch it on", ["click", 'role=checkbox[name="Dark mode"]']);
  await web("the box is checked", ["snapshot"], { includes: [CHECKED] });
  await web("keep the dark page", ["screenshot", "--name", "dark-mode-on"]);
  await web("switch it off", ["click", 'role=checkbox[name="Dark mode"]']);
  await web("the box is unchecked", ["snapshot"], { includes: [BOX], excludes: [CHECKED] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });

  // The setting is stored in the browser and must survive a reload. The counter marks the page:
  // it is 1 before the reload and 0 on a page that was loaded again.
  await web("switch it on again", ["click", 'role=checkbox[name="Dark mode"]']);
  await web("mark the page", ["click", 'role=button[name="Count: 0"]']);
  await web("the mark is set", ["snapshot"], { includes: ['button "Count: 1"', CHECKED] });
  await web("reload the page", ["press", "ControlOrMeta+r"]);
  await web("the page was loaded again and dark mode is still on", ["snapshot"], {
    includes: ['button "Count: 0"', CHECKED],
  });
}
