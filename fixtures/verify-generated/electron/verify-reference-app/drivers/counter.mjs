// Drives the counter: the button starts at 0 and every click adds one.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("attach to the app", ["attach", app.url]);
  await web("the counter starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });

  await web("click the counter", ["click", 'role=button[name="Count: 0"]']);
  await web("it shows 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });

  await web("click it again", ["click", 'role=button[name="Count: 1"]']);
  await web("it shows 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  await web("keep the end state as a picture", ["screenshot", "--name", "counter"]);
}
