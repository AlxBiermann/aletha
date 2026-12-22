import { browser } from "../app.mjs";

// The counter's accessible name is its count, so a fixed name would match only once.
const COUNTER = "role=button[name=/^Count: /]";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the app", ["open", app.url]);
  await web("the count starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });

  await web("click the counter", ["click", COUNTER]);
  await web("the count is 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", COUNTER]);
  await web("the count is 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });

  await web("reload the page", ["reload"]);
  await web("the count starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
