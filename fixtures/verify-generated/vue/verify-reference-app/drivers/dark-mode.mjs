export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const checked = 'checkbox "Dark mode" [checked]';
  async function checkTheme(dark) {
    await web("check the switch and fresh count", ["snapshot"], {
      includes: ['button "Count: 0"', dark ? checked : 'checkbox "Dark mode"'],
      excludes: dark ? [] : [checked],
    });
    await web("check the text colour", ["style", "html", "color"], {
      includes: [dark ? "rgb(240, 240, 240)" : "rgb(26, 26, 26)"],
    });
    await web("check the background", ["style", "html", "background-color"], {
      includes: [dark ? "rgb(26, 26, 26)" : "rgb(255, 255, 255)"],
    });
  }

  await web("open the app", ["open", app.url]);
  await checkTheme(false);
  for (const dark of [true, false]) {
    await web("toggle dark mode", ["click", 'role=checkbox[name="Dark mode"]']);
    await checkTheme(dark);
    await web("change in-memory state", ["click", 'role=button[name="Count: 0"]']);
    await web("check the count before reload", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("reload in this browser", ["reload"]);
    await checkTheme(dark);
    await web("capture the saved choice", ["screenshot", "--name", dark ? "dark" : "light"]);
  }
  await web("check for browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
