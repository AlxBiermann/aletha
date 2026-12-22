import { browser } from "../app.mjs";

// The computed values of the four properties public/styles.css sets on the root element.
const LIGHT = {
  color: "rgb(26, 26, 26)",
  "background-color": "rgb(255, 255, 255)",
  "color-scheme": "normal",
  "accent-color": "rgb(0, 108, 99)",
};
const DARK = {
  color: "rgb(240, 240, 240)",
  "background-color": "rgb(26, 26, 26)",
  "color-scheme": "dark",
  "accent-color": "rgb(131, 229, 212)",
};

export default async function drive(ctx, app) {
  const web = browser(ctx);
  const box = 'role=checkbox[name="Dark mode"]';
  const CHECKED = 'checkbox "Dark mode" [checked]';

  /** Asserts the checkbox, all four values of the theme and the count on the counter. */
  const looks = async (label, theme, count) => {
    const dark = theme === DARK;
    await web(label, ["snapshot"], {
      includes: [dark ? CHECKED : 'checkbox "Dark mode"', `button "Count: ${count}"`],
      excludes: dark ? [] : [CHECKED],
    });
    for (const [property, value] of Object.entries(theme)) {
      const { out } = await web(`${label}: ${property}`, ["style", "html", property]);
      if (out.trim() !== value) {
        ctx.fail(`${label}: expected ${property} ${value}, found ${out.trim()}`);
      }
    }
  };
  // The count lives in memory only, so a count back at 0 shows that the page loaded again.
  const reload = async () => {
    await web("count once", ["click", "role=button[name=/^Count: /]"]);
    await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("load the page again", ["reload"]);
  };

  await web("open the app", ["open", app.url]);
  await looks("the page starts light", LIGHT, 0);
  await web("turn dark mode on", ["click", box]);
  await looks("the page is dark", DARK, 0);
  await web("keep the dark page", ["screenshot", "--name", "dark"]);
  await reload();
  await looks("the page is still dark after a reload", DARK, 0);
  await web("turn dark mode off", ["click", box]);
  await looks("the page is light again", LIGHT, 0);
  await web("keep the light page", ["screenshot", "--name", "light"]);
  await reload();
  await looks("the page is still light after a reload", LIGHT, 0);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
