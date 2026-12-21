import { browser } from "../app.mjs";

const BOX = 'role=checkbox[name="Dark mode"]';
const CHECKED = 'checkbox "Dark mode" [checked]';
/** The colours styles.css sets on the root element. */
const LIGHT = { background: "rgb(255, 255, 255)", text: "rgb(26, 26, 26)" };
const DARK = { background: "rgb(26, 26, 26)", text: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts the checkbox and both colours of the page, and the count beside them. */
  async function looks(when, dark, count) {
    await web(`${when}: the checkbox`, ["snapshot"], {
      includes: [dark ? CHECKED : 'checkbox "Dark mode"', `button "Count: ${count}"`],
      excludes: dark ? [] : [CHECKED],
    });
    const { background, text } = dark ? DARK : LIGHT;
    await web(`${when}: the background`, ["style", "html", "background-color"], {
      includes: [background],
    });
    await web(`${when}: the text`, ["style", "html", "color"], { includes: [text] });
  }

  /** Reloads the page; the count, which only lives in memory, shows that it loaded again. */
  async function reload(when, dark) {
    await web("raise the count", ["click", 'role=button[name="Count: 0"]']);
    await looks(`${when}, before the reload`, dark, 1);
    await web("load the page again", ["reload"]);
    await looks(`${when}, after the reload`, dark, 0);
  }

  await web("open the app", ["open", app.url]);
  await looks("first visit", false, 0);

  await web("switch dark mode on", ["click", BOX]);
  await looks("switched on", true, 0);
  await web("picture of dark mode", ["screenshot", "--name", "dark-mode-on"]);
  await reload("on", true);

  await web("switch dark mode off", ["click", BOX]);
  await looks("switched off", false, 0);
  await web("picture of light mode", ["screenshot", "--name", "dark-mode-off"]);
  await reload("off", false);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
