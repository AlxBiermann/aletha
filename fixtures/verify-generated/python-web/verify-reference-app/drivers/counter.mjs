export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // The button's name is its count, so it is targeted by a pattern on the name.
  const counter = "role=button[name=/^Count: /]";

  await web("open the app", ["open", app.url]);
  await web("the count starts at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 1"'],
  });
  await web("click the counter", ["click", counter]);
  await web("the count is 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", counter]);
  await web("the count is 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });
  await web("screenshot the count", ["screenshot", "--name", "counter-2"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
