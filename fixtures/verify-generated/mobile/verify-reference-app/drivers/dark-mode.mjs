import { mobile, noCrash, restart, screen } from "../app.mjs";

const LIGHT = "colour: #ffffff ";
const DARK = "colour: #1a1a1a ";

/** Asserts the switch, the count beside it and the background of the screen. */
async function expectMode(ctx, label, { dark, count = 0 }) {
  await screen(ctx, label, { dark, count });
  await mobile(ctx, `${label}: the background`, ["colour"], { includes: [dark ? DARK : LIGHT] });
}

/** Counts once, so that the count shows whether the app was really started again. */
async function startAgain(ctx, dark) {
  await mobile(ctx, "tap the counter", ["tap", "Count: 0"]);
  await expectMode(ctx, "the app holds a count", { dark, count: 1 });
  await restart(ctx);
}

export default async function drive(ctx) {
  await expectMode(ctx, "a first start is light", { dark: false });

  await mobile(ctx, "switch dark mode on", ["tap", "Dark mode"]);
  await expectMode(ctx, "the app is dark", { dark: true });
  await mobile(ctx, "save the dark app", ["screenshot", "--name", "dark-mode-on"]);
  await startAgain(ctx, true);
  await expectMode(ctx, "still dark after the restart", { dark: true });

  await mobile(ctx, "switch dark mode off", ["tap", "Dark mode"]);
  await expectMode(ctx, "the app is light again", { dark: false });
  await mobile(ctx, "save the light app", ["screenshot", "--name", "dark-mode-off"]);
  await startAgain(ctx, false);
  await expectMode(ctx, "still light after the restart", { dark: false });
  await noCrash(ctx);
}
