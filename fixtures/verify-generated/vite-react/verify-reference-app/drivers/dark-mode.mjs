import { browser, rendered } from "../app.mjs";

const BOX = 'checkbox "Dark mode"';
const LIGHT = { checked: false, background: "rgb(255, 255, 255)", text: "rgb(26, 26, 26)" };
const DARK = { checked: true, background: "rgb(26, 26, 26)", text: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = browser(ctx);

  /** Asserts everything that makes the page light or dark. */
  async function shows(state, when) {
    await web(`the box is ${state.checked ? "checked" : "unchecked"} ${when}`, ["snapshot"], {
      includes: [state.checked ? `${BOX} [checked]` : BOX],
      excludes: state.checked ? [] : [`${BOX} [checked]`],
    });
    await web(`the background ${when}`, ["style", "html", "background-color"], {
      includes: [state.background],
    });
    await web(`the text colour ${when}`, ["style", "html", "color"], { includes: [state.text] });
  }

  /** After a load: the counter is at 0, then raised to 1, so the next reload can be seen. */
  async function count(when) {
    await rendered(web, `the counter is at 0 ${when}`, { includes: ['button "Count: 0"'] });
    await web("raise the counter, which only memory keeps", [
      "click",
      'role=button[name="Count: 0"]',
    ]);
    await web("the counter is at 1", ["snapshot"], { includes: ['button "Count: 1"'] });
  }

  await web("open the app", ["open", app.url]);
  await count("on the first visit");
  await shows(LIGHT, "on the first visit");

  await web("switch dark mode on", ["click", 'role=checkbox[name="Dark mode"]']);
  await shows(DARK, "after switching it on");
  await web("reload the page", ["reload"]);
  await count("after the reload");
  await shows(DARK, "after the reload");
  await web("keep a picture of the dark page", ["screenshot", "--name", "dark-mode-on"]);

  await web("switch dark mode off", ["click", 'role=checkbox[name="Dark mode"]']);
  await shows(LIGHT, "after switching it off");
  await web("reload the page again", ["reload"]);
  await count("after the second reload");
  await shows(LIGHT, "after the second reload");
  await web("keep a picture of the light page", ["screenshot", "--name", "dark-mode-off"]);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
