export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("start at zero", ["snapshot"], { includes: ['button "Count: 0"'] });
  for (const count of [0, 1]) {
    await web("increment", ["click", `role=button[name="Count: ${count}"]`]);
    await web(`show ${count + 1} instead of ${count}`, ["snapshot"], {
      includes: [`button "Count: ${count + 1}"`],
      excludes: [`button "Count: ${count}"`],
    });
  }
  await web("capture the count", ["screenshot", "--name", "count-two"]);
  await web("reload the page", ["reload"]);
  await web("start over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web("no browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
