// Drives the dark mode setting as far as a driver can: the box and its state. The colours and
// the setting after a new start of the app are out of its reach, so it fails there by design.
const BOX = 'role=checkbox[name="Dark mode"]';

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("attach to the app", ["attach", app.url]);
  await web("dark mode starts switched off", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });

  await web("switch dark mode on", ["click", BOX]);
  await web("the box is checked", ["snapshot"], { includes: ['checkbox "Dark mode" [checked]'] });

  await web("switch it off again", ["click", BOX]);
  await web("the box is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: ['checkbox "Dark mode" [checked]'],
  });

  await web("switch it on for the next start", ["click", BOX]);
  await web("the box is checked", ["snapshot"], { includes: ['checkbox "Dark mode" [checked]'] });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  await web("keep the dark page as a picture", ["screenshot", "--name", "dark-mode"]);

  ctx.fail(
    "dark mode is driven only as far as the box: no action reads a colour, so the dark page is not asserted, and a driver cannot quit the app and start it again on the same profile, so the kept setting is not asserted",
  );
}
