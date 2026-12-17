export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const box = 'checkbox "Dark mode"';
  const checked = `${box} [checked]`;

  async function checkTheme(dark, count) {
    await web("check the checkbox and count", ["snapshot"], {
      includes: [dark ? checked : box, `button "Count: ${count}"`],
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
  await checkTheme(false, 0);
  for (const dark of [true, false]) {
    const theme = dark ? "dark" : "light";
    await web(`switch to ${theme}`, ["click", 'role=checkbox[name="Dark mode"]']);
    await checkTheme(dark, 0);
    await web("mark this load", ["click", 'role=button[name="Count: 0"]']);
    await checkTheme(dark, 1);
    await web(`reload with the ${theme} theme`, ["reload"]);
    await checkTheme(dark, 0);
    await web(`capture restored ${theme} theme`, ["screenshot", "--name", `${theme}-theme`]);
  }
  await web("no browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
