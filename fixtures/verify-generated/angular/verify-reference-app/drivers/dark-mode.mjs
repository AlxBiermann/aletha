export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  async function theme(dark) {
    const box = 'checkbox "Dark mode"';
    const checked = `${box} [checked]`;
    await web("check setting and count", ["snapshot"], {
      includes: [dark ? checked : box, 'button "Count: 0"'],
      excludes: dark ? [] : [checked],
    });
    await web("page background", ["style", "html", "background-color"], {
      includes: [dark ? "rgb(26, 26, 26)" : "rgb(255, 255, 255)"],
    });
    await web("page text", ["style", "html", "color"], {
      includes: [dark ? "rgb(240, 240, 240)" : "rgb(26, 26, 26)"],
    });
  }

  await theme(false);
  for (const dark of [true, false]) {
    await web("toggle dark mode", ["click", 'role=checkbox[name="Dark mode"]']);
    await theme(dark);
    await web("change transient state", ["click", 'role=button[name="Count: 0"]']);
    await web("counter advanced", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("reload without clearing storage", ["reload"]);
    await theme(dark);
    if (dark) await web("capture dark page", ["screenshot", "--name", "dark-mode"]);
  }
  await web("no browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
