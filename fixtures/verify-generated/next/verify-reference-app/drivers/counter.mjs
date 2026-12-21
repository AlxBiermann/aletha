// Drives the counter: it starts at 0, each click adds one, and it starts over with the page.
import { browser } from "../app.mjs";

const COUNTER = "role=button[name=/^Count: /]";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  const shows = (label, count) =>
    web(label, ["snapshot"], { includes: [`button "Count: ${count}"`] });

  await web("open the app", ["open", app.url]);
  await shows("the count starts at 0", 0);
  await web("click the counter", ["click", COUNTER]);
  await shows("the count is 1", 1);
  await web("click the counter again", ["click", COUNTER]);
  await shows("the count is 2", 2);
  await web("show the count to a reviewer", ["screenshot", "--name", "counter-two-clicks"]);

  await web("load the page again", ["reload"]);
  await shows("the count starts over", 0);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
