import { browser } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the app", ["open", app.url]);
  await web("the count starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });
  for (const count of [1, 2, 3]) {
    await web(`click the counter, time ${count}`, ["click", "role=button[name=/^Count: /]"]);
    await web(`the count is ${count}`, ["snapshot"], {
      includes: [`button "Count: ${count}"`],
      excludes: [`button "Count: ${count - 1}"`],
    });
  }
  await web("save the count for a reviewer", ["screenshot", "--name", "counter"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  await web("load the page again", ["reload"]);
  await web("the count starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 3"'],
  });
}
