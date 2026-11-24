// Driver of features/counter.md: `trellis verify drive counter` calls it with the runner's ctx and
// what launch() resolved to. Every check is an `expect` the runner evaluates.

/** Opens the app, clicks the counter once and expects `Count: 1`. */
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.trellis(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("the counter starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });
  await web("click the counter", ["click", "#count"]);
  await web("one click counts to 1", ["snapshot"], { includes: ['button "Count: 1"'] });
}
