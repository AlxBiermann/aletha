import { browser } from "../app.mjs";

const CHECKBOX = 'role=checkbox[name="Dark mode"]';
const COUNTER = "role=button[name=/^Count: /]";

// What `:root` and `:root.dark` in reference_app/static/styles.css set, as the browser computes it.
const LIGHT = {
  "background-color": "rgb(255, 255, 255)",
  color: "rgb(26, 26, 26)",
  "color-scheme": "normal",
  "accent-color": "rgb(0, 108, 99)",
};
const DARK = {
  "background-color": "rgb(26, 26, 26)",
  color: "rgb(240, 240, 240)",
  "color-scheme": "dark",
  "accent-color": "rgb(131, 229, 212)",
};

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts the whole state: the checkbox and every value of the colour scheme. */
  const expectMode = async (when, dark) => {
    const checked = 'checkbox "Dark mode" [checked]';
    await web(`${when}: the checkbox is ${dark ? "on" : "off"}`, ["snapshot"], {
      includes: dark ? [checked] : ['checkbox "Dark mode"'],
      excludes: dark ? [] : [checked],
    });
    for (const [property, value] of Object.entries(dark ? DARK : LIGHT)) {
      const label = `${when}: ${property} is ${dark ? "dark" : "light"}`;
      const { out } = await web(label, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`${label}: expected ${value}, found ${out.trim()}`);
    }
  };

  /** Reloads the page; the count, which the page keeps only in memory, shows that it did. */
  const reload = async () => {
    await web("click the counter", ["click", COUNTER]);
    await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("reload the page", ["reload"]);
    await web("the page started over", ["snapshot"], { includes: ['button "Count: 0"'] });
  };

  await web("open the app", ["open", app.url]);
  await expectMode("first visit", false);

  await web("switch dark mode on", ["click", CHECKBOX]);
  await expectMode("switched on", true);
  await reload();
  await expectMode("on, after a reload", true);
  await web("screenshot the dark page", ["screenshot", "--name", "dark-mode-on"]);

  await web("switch dark mode off", ["click", CHECKBOX]);
  await expectMode("switched off", false);
  await reload();
  await expectMode("off, after a reload", false);
  await web("screenshot the light page", ["screenshot", "--name", "dark-mode-off"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
