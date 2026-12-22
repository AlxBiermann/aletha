import { attach } from "../app.mjs";

const BOX = 'role=checkbox[name="Dark mode"]';
const CHECKED = 'checkbox "Dark mode" [checked]';
const COUNTER = "role=button[name=/^Count: /]";
// The computed colours of `:root` and `:root.dark` in styles.css.
const LIGHT = { background: "rgb(255, 255, 255)", text: "rgb(26, 26, 26)" };
const DARK = { background: "rgb(26, 26, 26)", text: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = await attach(ctx, app);
  const colours = async (name, { background, text }) => {
    await web(`the background is that of ${name} mode`, ["style", "html", "background-color"], {
      includes: [background],
    });
    await web(`the text colour is that of ${name} mode`, ["style", "html", "color"], { includes: [text] });
  };
  const isLight = async (label, includes = []) => {
    await web(label, ["snapshot"], {
      includes: ['checkbox "Dark mode"', ...includes],
      excludes: [CHECKED],
    });
    await colours("light", LIGHT);
  };
  const isDark = async (label, includes = []) => {
    await web(label, ["snapshot"], { includes: [CHECKED, ...includes] });
    await colours("dark", DARK);
  };
  /** Reloads; the count, kept in memory only, shows by going back to 0 that the page is new. */
  const reload = async () => {
    await web("count one", ["click", COUNTER]);
    await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
    await web("load the page again", ["reload"]);
  };

  await isLight("a fresh start has dark mode off");

  await web("switch dark mode on", ["click", BOX]);
  await isDark("dark mode is on");
  await web("keep a picture of dark mode", ["screenshot", "--name", "dark-mode-on"]);
  await reload();
  await isDark("dark mode is still on after the reload", ['button "Count: 0"']);

  await web("switch dark mode off", ["click", BOX]);
  await isLight("dark mode is off");
  await reload();
  await isLight("dark mode is still off after the reload", ['button "Count: 0"']);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
