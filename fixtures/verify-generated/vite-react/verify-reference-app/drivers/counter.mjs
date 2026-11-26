// Drives the counter: it starts at 0 and each click on it adds one.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // The button's name holds its count, so it is found by a regular expression on the name.
  const counter = "role=button[name=/^Count: /]";

  await web("open the app", ["open", app.url]);
  await web("the counter starts at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 1"'],
  });
  await web("click the counter", ["click", counter]);
  await web("one click counts 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", counter]);
  await web("click the counter a third time", ["click", counter]);
  await web("three clicks count 3", ["snapshot"], {
    includes: ['button "Count: 3"'],
    excludes: ['button "Count: 1"', 'button "Count: 2"'],
  });
  await web("show the counter at 3", ["screenshot", "--name", "counter-3"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
