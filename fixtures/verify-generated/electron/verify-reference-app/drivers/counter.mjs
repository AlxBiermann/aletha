import { attach } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = await attach(ctx, app);
  await web("the counter starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });
  for (const count of [1, 2, 3]) {
    // The button's name is its count, so the target is a pattern.
    await web("click the counter", ["click", "role=button[name=/^Count: /]"]);
    await web(`the counter shows ${count}`, ["snapshot"], {
      includes: [`button "Count: ${count}"`],
      excludes: [`button "Count: ${count - 1}"`],
    });
  }
  await web("keep a picture of the count", ["screenshot", "--name", "counter-3"]);
  await web("load the page again", ["reload"]);
  await web("the counter starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 3"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
