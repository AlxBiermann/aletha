// Drives the counter button: it starts at 0 and each click adds one.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("open the app", ["open", app.url]);
  await web("the counter starts at 0", ["snapshot"], {
    includes: ['heading "Aletha reference app"', 'button "Count: 0"'],
    excludes: ['button "Count: 1"'],
  });
  for (let count = 1; count <= 3; count += 1) {
    await web(`click the counter (${count})`, ["click", "role=button[name=/^Count: /]"]);
    await web(`the counter reads ${count}`, ["snapshot"], {
      includes: [`button "Count: ${count}"`],
      excludes: [`button "Count: ${count - 1}"`],
    });
  }
  await web("screenshot of the count 3", ["screenshot", "--name", "counter-3"], {
    includes: ["counter-3.png"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
