// Drives the dark mode: off at first, switched on and off, and kept both ways over a reload.
import { browser } from "../app.mjs";

const BOX = 'role=checkbox[name="Dark mode"]';
const CHECKED = 'checkbox "Dark mode" [checked]';
const ROUNDS = 5;

/** The computed colours of the root element, where app/styles.css sets them. */
const LIGHT = { "background-color": "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" };
const DARK = { "background-color": "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts the box and both colours; the box may follow a page load late. */
  async function isDark(dark) {
    const mode = dark ? "dark" : "light";
    for (let round = 1; ; round += 1) {
      const { out } = await web(`the box says ${mode} (look ${round})`, ["snapshot"], {
        includes: ['checkbox "Dark mode"'],
      });
      if (out.includes(CHECKED) === dark) break;
      if (round === ROUNDS) ctx.fail(`the box does not say ${mode} after ${ROUNDS} looks`);
    }
    for (const [property, value] of Object.entries(dark ? DARK : LIGHT)) {
      const { out } = await web(`${property} is ${mode}`, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`${mode}: ${property} is ${out.trim()}, not ${value}`);
    }
  }

  /**
   * The count is kept only in memory: 0 shows that the page was loaded anew, and 1 after a click
   * that the browser's code runs, so the stored setting has been read by then.
   */
  async function isFreshAndAlive() {
    await web("the page is freshly loaded", ["snapshot"], { includes: ['button "Count: 0"'] });
    await web("click the counter", ["click", "role=button[name=/^Count: /]"]);
    await web("the page answers", ["snapshot"], { includes: ['button "Count: 1"'] });
  }

  await web("open the app", ["open", app.url]);
  await isFreshAndAlive();
  await isDark(false);

  await web("switch dark mode on", ["click", BOX]);
  await isDark(true);
  await web("load the page again", ["reload"]);
  await isFreshAndAlive();
  await isDark(true);
  await web("show dark mode to a reviewer", ["screenshot", "--name", "dark-mode-on"]);

  await web("switch dark mode off", ["click", BOX]);
  await isDark(false);
  await web("load the page again", ["reload"]);
  await isFreshAndAlive();
  await isDark(false);
  await web("show light mode to a reviewer", ["screenshot", "--name", "dark-mode-off"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
