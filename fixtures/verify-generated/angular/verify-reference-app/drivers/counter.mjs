export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("starts at zero", ["snapshot"], { includes: ['button "Count: 0"'] });
  for (const count of [0, 1]) {
    await web("increment", ["click", `role=button[name="Count: ${count}"]`]);
    await web("one higher", ["snapshot"], { includes: [`button "Count: ${count + 1}"`] });
  }
  await web("reload", ["reload"]);
  await web("back to zero", ["snapshot"], { includes: ['button "Count: 0"'] });
  await web("no browser errors", ["console", "error"], { includes: ["Errors: 0"] });
}
