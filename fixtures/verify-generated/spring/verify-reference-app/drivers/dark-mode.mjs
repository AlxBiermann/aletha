import { web } from "../app.mjs";

const TOGGLE = 'role=checkbox[name="Dark mode"]';
const CHECKED = 'checkbox "Dark mode" [checked]';
const LIGHT = {
  checked: false,
  colours: {
    "background-color": "rgb(255, 255, 255)",
    color: "rgb(26, 26, 26)",
    "accent-color": "rgb(0, 108, 99)",
    "color-scheme": "normal",
  },
};
const DARK = {
  checked: true,
  colours: {
    "background-color": "rgb(26, 26, 26)",
    color: "rgb(240, 240, 240)",
    "accent-color": "rgb(131, 229, 212)",
    "color-scheme": "dark",
  },
};

/** Asserts the checkbox and all four computed values that make up the mode. */
async function expectMode(ctx, label, mode) {
  await web(ctx, label, ["snapshot"], {
    includes: [mode.checked ? CHECKED : 'checkbox "Dark mode"'],
    excludes: mode.checked ? [] : [CHECKED],
  });
  for (const [property, value] of Object.entries(mode.colours)) {
    const { out } = await web(ctx, `${label}: ${property}`, ["style", "html", property]);
    if (out.trim() !== value) {
      ctx.fail(`${label}: ${property} is ${out.trim()}, expected ${value}`);
    }
  }
}

/** Reloads; the count, which the page keeps only in memory, shows that it really loaded again. */
async function reload(ctx) {
  await web(ctx, "click the counter", ["click", "role=button[name=/^Count: /]"]);
  await web(ctx, "the page holds a count", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web(ctx, "reload the page", ["reload"]);
  await web(ctx, "the count started over", ["snapshot"], { includes: ['button "Count: 0"'] });
}

export default async function drive(ctx, app) {
  await web(ctx, "open the app", ["open", app.url]);
  await expectMode(ctx, "a first visit is light", LIGHT);

  await web(ctx, "switch dark mode on", ["click", TOGGLE]);
  await expectMode(ctx, "the page is dark", DARK);
  await web(ctx, "save the dark page", ["screenshot", "--name", "dark-mode-on"]);
  await reload(ctx);
  await expectMode(ctx, "still dark after the reload", DARK);

  await web(ctx, "switch dark mode off", ["click", TOGGLE]);
  await expectMode(ctx, "the page is light again", LIGHT);
  await web(ctx, "save the light page", ["screenshot", "--name", "dark-mode-off"]);
  await reload(ctx);
  await expectMode(ctx, "still light after the reload", LIGHT);

  await web(ctx, "nothing was logged as an error", ["console", "error"], {
    includes: ["Errors: 0"],
  });
}
