// Drives the dark mode setting: the checkbox paints the page dark, the choice survives a reload of
// the page, and unchecking it paints the page light again, also after the next reload.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const box = 'role=checkbox[name="Dark mode"]';
  // src/styles.css paints the root element: `:root` light, `:root.dark` dark. A computed colour
  // is printed as rgb(), so #ffffff is rgb(255, 255, 255) and #1a1a1a is rgb(26, 26, 26).
  const LIGHT = "rgb(255, 255, 255)";
  const DARK = "rgb(26, 26, 26)";

  /** Fails unless the page's background is exactly `want`. */
  const background = async (label, want) => {
    const { out } = await web(label, ["style", "html", "background-color"]);
    if (out.trim() !== want) ctx.fail(`${label}: html background-color is ${out.trim()}, expected ${want}`);
  };

  await web("open the app", ["open", app.url]);
  await web("dark mode starts off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });
  await background("the page starts light", LIGHT);

  await web("turn dark mode on", ["click", box]);
  await web("the checkbox is checked", ["snapshot"], { includes: ['checkbox "Dark mode" [checked]'] });
  await background("the page is dark", DARK);
  await web("show the dark page", ["screenshot", "--name", "dark-mode-on"], {
    includes: ["artifact: screenshot"],
  });

  await web("load the page again", ["reload"], { includes: ["ok: reload"] });
  await web("dark mode is still on after the reload", ["snapshot"], {
    includes: ['checkbox "Dark mode" [checked]'],
  });
  await background("the page is still dark after the reload", DARK);

  await web("turn dark mode off", ["click", box]);
  await web("the checkbox is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });
  await background("the page is light again", LIGHT);

  await web("load the page once more", ["reload"], { includes: ["ok: reload"] });
  await web("dark mode stays off after the reload", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });
  await background("the page stays light after the reload", LIGHT);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
