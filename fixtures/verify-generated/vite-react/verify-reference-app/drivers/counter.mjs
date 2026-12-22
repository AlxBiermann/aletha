import { browser, rendered } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the app", ["open", app.url]);
  await rendered(web, "the counter starts at 0", { includes: ['button "Count: 0"'] });
  for (let count = 1; count <= 3; count += 1) {
    await web(`click the counter, click ${count}`, ["click", "role=button[name=/^Count: /]"]);
    await web(`the counter shows ${count}`, ["snapshot"], {
      includes: [`button "Count: ${count}"`],
      excludes: [`button "Count: ${count - 1}"`],
    });
  }
  await web("keep a picture of the count", ["screenshot", "--name", "counter"]);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
