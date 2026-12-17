export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("the count starts at zero", ["snapshot"], { includes: ['button "Count: 0"'] });
  for (const count of [0, 1]) {
    await web(`increment from ${count}`, ["click", `role=button[name="Count: ${count}"]`]);
    await web("the same button shows the next count", ["snapshot"], {
      includes: [`button "Count: ${count + 1}"`],
      excludes: [`button "Count: ${count}"`],
    });
  }
  await web("reload the page", ["reload"]);
  await web("the count starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web("check for browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
