// Drives the counter: a button whose name is its count, kept in the page's memory only.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // A name between slashes is a regular expression: the button's name changes with each click.
  const counter = "role=button[name=/^Count: /]";

  await web("open the app", ["open", app.url]);
  await web("the counter starts at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 1"'],
  });
  await web("click the counter", ["click", counter]);
  await web("the counter shows 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", counter]);
  await web("click the counter a third time", ["click", counter]);
  await web("the counter shows 3", ["snapshot"], {
    includes: ['button "Count: 3"'],
    excludes: ['button "Count: 1"', 'button "Count: 2"'],
  });
  await web("reload the page", ["reload"]);
  await web("the counter starts over at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 3"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
