export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const toggle = 'role=checkbox[name="Dark mode"]';
  const counter = "role=button[name=/^Count: /]";
  const checked = 'checkbox "Dark mode" [checked]';
  // Computed values of the rules `:root` and `:root.dark` in reference_app/static/styles.css.
  const themes = {
    light: { "background-color": "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" },
    dark: { "background-color": "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" },
  };

  /** Both colours of the root element, each compared whole. */
  const expectTheme = async (name) => {
    for (const [property, value] of Object.entries(themes[name])) {
      const { out } = await web(`the page's ${property} is ${name}`, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`html ${property}: expected ${value} (${name}), got ${out.trim()}`);
    }
  };

  await web("open the app", ["open", app.url]);
  await web("dark mode starts off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectTheme("light");

  await web("turn dark mode on", ["click", toggle]);
  await web("the box is checked", ["snapshot"], { includes: [checked] });
  await expectTheme("dark");

  // The count lives only in memory: its reset shows that the page really loaded again.
  await web("count once before the reload", ["click", counter]);
  await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web("reload the page", ["reload"], { includes: ["ok: reload"] });
  await web("the page started over and dark mode stayed on", ["snapshot"], {
    includes: ['button "Count: 0"', checked],
  });
  await expectTheme("dark");
  await web("screenshot dark mode after the reload", ["screenshot", "--name", "dark-mode-after-reload"], {
    includes: ["artifact: screenshot"],
  });

  await web("turn dark mode off", ["click", toggle]);
  await web("the box is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectTheme("light");

  await web("count once before the second reload", ["click", counter]);
  await web("the count is 1 again", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web("reload the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the page started over and dark mode stayed off", ["snapshot"], {
    includes: ['button "Count: 0"', 'checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectTheme("light");
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
