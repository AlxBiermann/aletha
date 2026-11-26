// Drives the dark-mode switch: the colours of the page, and the setting surviving a reload in
// both states (it is kept in localStorage under "dark-mode").
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** Reads one computed property of `html` (where `:root.dark` sets it) and compares it exactly. */
  const expectStyle = async (label, property, value) => {
    const { out } = await web(label, ["style", "html", property]);
    if (out.trim() !== value) ctx.fail(`html ${property} is ${out.trim()}, expected ${value}`);
  };
  /** Snapshots for a fixed number of rounds until one holds `text`: the effect that reads localStorage runs after the load. */
  const waitForSnapshot = async (label, text) => {
    for (let round = 0; round < 20; round += 1) {
      const { out } = await web(`${label} (round ${round + 1})`, ["snapshot"]);
      if (out.includes(text)) return;
    }
  };
  const box = 'role=checkbox[name="Dark mode"]';
  const checked = 'checkbox "Dark mode" [checked]';
  const light = { background: "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" };
  const dark = { background: "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" };

  await web("open the app", ["open", app.url]);
  await web("dark mode starts off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectStyle("the page starts light: background", "background-color", light.background);
  await expectStyle("the page starts light: text", "color", light.color);

  await web("switch dark mode on", ["click", box]);
  await web("the box is checked", ["snapshot"], { includes: [checked] });
  await expectStyle("the page is dark: background", "background-color", dark.background);
  await expectStyle("the page is dark: text", "color", dark.color);

  await web("reload the page", ["reload"]);
  await waitForSnapshot("wait for the stored setting", checked);
  await web("dark mode is still on after the reload", ["snapshot"], { includes: [checked] });
  await expectStyle("the page is still dark: background", "background-color", dark.background);
  await web("screenshot the dark page", ["screenshot", "--name", "dark-mode"], {
    includes: ["artifact: screenshot"],
  });

  await web("switch dark mode off", ["click", box]);
  await web("the box is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectStyle("the page is light again: background", "background-color", light.background);

  await web("reload the page again", ["reload"]);
  // Unchecked is also what the server renders: make the browser's code answer a click first, so
  // the effect that reads the stored setting has run before the box is asserted.
  await web("click the counter", ["click", "role=button[name=/^Count: /]"]);
  await web("the page's code is running", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web("dark mode is still off after the reload", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [checked],
  });
  await expectStyle("the page is still light: background", "background-color", light.background);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
