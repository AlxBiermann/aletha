// Driver of the feature counter: attaches to the running app and clicks its counter as a user does.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // A name between slashes is a regular expression: the counter's name changes with each click.
  const counter = "role=button[name=/^Count: /]";

  await web("attach to the app", ["attach", app.url]);
  await web("the counter starts at 0", ["snapshot"], {
    includes: ['heading "Aletha reference app"', 'button "Count: 0"'],
    excludes: ['button "Count: 1"'],
  });
  await web("click the counter", ["click", counter]);
  await web("the counter shows 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", counter]);
  await web("the counter shows 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });
  await web("capture the counter at 2", ["screenshot", "--name", "counter-2"], {
    includes: ["artifact: screenshot"],
  });
  await web("load the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the counter starts over at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
