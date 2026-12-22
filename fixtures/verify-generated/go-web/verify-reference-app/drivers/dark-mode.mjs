import { browser } from "../app.mjs";

const SWITCH = 'role=checkbox[name="Dark mode"]';
const COUNTER = "role=button[name=/^Count: /]";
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

  /** Asserts the checkbox and all four style values of the light or the dark page. */
  const isDark = async (when, dark) => {
    const checked = 'checkbox "Dark mode" [checked]';
    await web(`${when}: the box is ${dark ? "checked" : "not checked"}`, ["snapshot"], {
      includes: [dark ? checked : 'checkbox "Dark mode"'],
      excludes: dark ? [] : [checked],
    });
    for (const [property, want] of Object.entries(dark ? DARK : LIGHT)) {
      const label = `${when}: ${property} is ${want}`;
      const { out } = await web(label, ["style", "html", property]);
      if (out.trim() !== want) ctx.fail(`${label}: it is ${out.trim()}`);
    }
  };

  /** Reloads the page; the count, which lives in memory only, shows that the page really loaded again. */
  const reload = async (when) => {
    await web(`${when}: count once`, ["click", COUNTER]);
    await web(`${when}: the count is 1`, ["snapshot"], { includes: ['button "Count: 1"'] });
    await web(`${when}: load the page again`, ["reload"]);
    await web(`${when}: the count started over`, ["snapshot"], { includes: ['button "Count: 0"'] });
  };

  await web("open the app", ["open", app.url]);
  await isDark("at first", false);

  await web("switch dark mode on", ["click", SWITCH]);
  await isDark("switched on", true);
  await web("save the dark page for a reviewer", ["screenshot", "--name", "dark-mode"]);
  await reload("while on");
  await isDark("on, after a reload", true);

  await web("switch dark mode off", ["click", SWITCH]);
  await isDark("switched off", false);
  await reload("while off");
  await isDark("off, after a reload", false);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
