// Dark mode: the checkbox switches the page between light and dark colours, and the setting is
// kept in the browser over a reload, both on and off.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const checkbox = 'role=checkbox[name="Dark mode"]';
  const counter = "role=button[name=/^Count: /]";
  // The theme is painted by :root and :root.dark in styles.css, so it is read on html.
  const themes = {
    light: { "background-color": "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" },
    dark: { "background-color": "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" },
  };
  const expectTheme = async (name) => {
    const checked = name === "dark";
    await web(
      `the checkbox is ${checked ? "checked" : "unchecked"}`,
      ["snapshot"],
      checked
        ? { includes: ['checkbox "Dark mode" [checked]'] }
        : { includes: ['checkbox "Dark mode"'], excludes: ['checkbox "Dark mode" [checked]'] },
    );
    for (const [property, value] of Object.entries(themes[name])) {
      const { out } = await web(`html ${property} is ${name}`, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`html ${property}: expected ${value} (${name}), got ${out.trim()}`);
    }
  };
  // A count lives only in memory: it starting over shows the reload really loaded the page again.
  const reload = async () => {
    await web("click the counter before the reload", ["click", counter]);
    await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("reload the page", ["reload"], { includes: ["ok: reload"] });
    await web("the page loaded again: the count started over", ["snapshot"], {
      includes: ['button "Count: 0"'],
      excludes: ['button "Count: 1"'],
    });
  };

  await web("open the app", ["open", app.url]);
  await expectTheme("light");

  await web("switch dark mode on", ["click", checkbox]);
  await expectTheme("dark");
  await web("screenshot dark mode", ["screenshot", "--name", "dark-mode"], {
    includes: ["artifact: screenshot"],
  });

  await reload();
  await expectTheme("dark");

  await web("switch dark mode off", ["click", checkbox]);
  await expectTheme("light");

  await reload();
  await expectTheme("light");

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
