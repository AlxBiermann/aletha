// Driver of the feature dark-mode: attaches to the running app, switches the setting and reads the
// page's colours, then reloads the page to show the setting stays.
const LIGHT = { background: "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" };
const DARK = { background: "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // The page's rules are `:root { … }` and `:root.dark { … }`: the colours answer on `html`.
  const expectColours = async (when, colours) => {
    for (const [name, property] of [
      ["background", "background-color"],
      ["color", "color"],
    ]) {
      const { out } = await web(`the page's ${property} ${when}`, ["style", "html", property]);
      if (out.trim() !== colours[name]) {
        ctx.fail(`${property} of html ${when}: ${out.trim()}, expected ${colours[name]}`);
      }
    }
  };
  const box = 'role=checkbox[name="Dark mode"]';
  const checked = 'checkbox "Dark mode" [checked]';

  await web("attach to the app", ["attach", app.url]);
  await web("dark mode starts off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectColours("while dark mode is off", LIGHT);

  await web("switch dark mode on", ["click", box]);
  await web("the box is checked", ["snapshot"], { includes: [checked] });
  await expectColours("after switching dark mode on", DARK);
  await web("capture the dark page", ["screenshot", "--name", "dark-mode-on"], {
    includes: ["artifact: screenshot"],
  });

  await web("load the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the box is still checked after the reload", ["snapshot"], { includes: [checked] });
  await expectColours("after the reload with dark mode on", DARK);

  await web("switch dark mode off", ["click", box]);
  await web("the box is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectColours("after switching dark mode off", LIGHT);

  await web("load the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the box is still unchecked after the reload", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectColours("after the reload with dark mode off", LIGHT);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
