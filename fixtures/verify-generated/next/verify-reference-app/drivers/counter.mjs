export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  const counter = "role=button[name=/^Count: /]";

  await web("open the app", ["open", app.url]);
  await web("the counter starts at 0", ["snapshot"], {
    includes: ['heading "Aletha reference app"', 'button "Count: 0"'],
  });
  for (let n = 1; n <= 3; n += 1) {
    await web(`click the counter (${n})`, ["click", counter]);
    await web(`the counter shows ${n}`, ["snapshot"], {
      includes: [`button "Count: ${n}"`],
      excludes: [`button "Count: ${n - 1}"`],
    });
  }
  await web("reload the page", ["reload"], { includes: ["ok: reload"] });
  await web("the counter started over at 0", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 3"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
