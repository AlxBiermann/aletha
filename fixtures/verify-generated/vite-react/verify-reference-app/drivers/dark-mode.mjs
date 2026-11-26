// Driver of features/dark-mode.md: switches dark mode on and off, reads the page's colours with
// `style` and loads the page again with `reload` to show that the setting is kept.

/** The computed colours of the root element, as `aletha drive web style` prints them. */
const LIGHT = { background: "rgb(255, 255, 255)", text: "rgb(26, 26, 26)" };
const DARK = { background: "rgb(26, 26, 26)", text: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  /** Asserts the checkbox's state and both colours of the page; `when` goes into the labels. */
  async function expectMode(when, dark) {
    const checked = 'checkbox "Dark mode" [checked]';
    await web(
      `${when}: the checkbox is ${dark ? "checked" : "not checked"}`,
      ["snapshot"],
      dark ? { includes: [checked] } : { includes: ['checkbox "Dark mode"'], excludes: [checked] },
    );
    const colours = dark ? DARK : LIGHT;
    await web(`${when}: the page's background`, ["style", "html", "background-color"], {
      includes: [colours.background],
    });
    await web(`${when}: the page's text`, ["style", "html", "color"], {
      includes: [colours.text],
    });
  }

  await web("open the app", ["open", app.url]);
  await expectMode("on a first visit", false);
  await web("keep the light page as a picture", ["screenshot", "--name", "dark-mode-off"]);

  await web("switch dark mode on", ["click", 'role=checkbox[name="Dark mode"]']);
  await expectMode("switched on", true);
  await web("keep the dark page as a picture", ["screenshot", "--name", "dark-mode-on"]);
  await web("load the page again", ["reload"]);
  await expectMode("switched on, after a reload", true);

  await web("switch dark mode off", ["click", 'role=checkbox[name="Dark mode"]']);
  await expectMode("switched off", false);
  await web("load the page once more", ["reload"]);
  await expectMode("switched off, after a reload", false);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
