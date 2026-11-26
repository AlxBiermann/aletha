// Drives the dark mode checkbox: it switches the page's colours and the choice survives a reload.
const LIGHT = { "background-color": "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" };
const DARK = { "background-color": "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" };
const CHECKED = 'checkbox "Dark mode" [checked]';

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  /** Asserts the checkbox state and both colours of `html`, compared as whole values. */
  async function expectMode(name, checked, colours) {
    await web(
      `the box is ${checked ? "checked" : "unchecked"} (${name})`,
      ["snapshot"],
      checked ? { includes: [CHECKED] } : { includes: ['checkbox "Dark mode"'], excludes: [CHECKED] },
    );
    for (const [property, value] of Object.entries(colours)) {
      const { out } = await web(`html ${property} is ${value} (${name})`, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`html ${property} is "${out.trim()}" (${name}), expected "${value}"`);
    }
  }

  await web("open the app", ["open", app.url]);
  await expectMode("fresh page", false, LIGHT);

  await web("switch dark mode on", ["click", 'role=checkbox[name="Dark mode"]']);
  await expectMode("after checking", true, DARK);
  await web("screenshot of dark mode", ["screenshot", "--name", "dark-mode-on"], {
    includes: ["dark-mode-on.png"],
  });
  await web("reload with dark mode on", ["reload"], { includes: ["ok: reload"] });
  await expectMode("after reload", true, DARK);

  await web("switch dark mode off", ["click", 'role=checkbox[name="Dark mode"]']);
  await expectMode("after unchecking", false, LIGHT);
  await web("reload with dark mode off", ["reload"], { includes: ["ok: reload"] });
  await expectMode("after the second reload", false, LIGHT);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
