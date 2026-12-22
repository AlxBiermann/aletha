import { web } from "../app.mjs";

// The button's name is the count, so the handle is the part that stays.
const COUNTER = "role=button[name=/^Count: /]";

export default async function drive(ctx, app) {
  await web(ctx, "open the app", ["open", app.url]);
  await web(ctx, "the count starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });
  await web(ctx, "click the counter", ["click", COUNTER]);
  await web(ctx, "the count is 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web(ctx, "click the counter again", ["click", COUNTER]);
  await web(ctx, "the count is 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });
  await web(ctx, "save the counted state", ["screenshot", "--name", "counter-two"]);
  await web(ctx, "reload the page", ["reload"]);
  await web(ctx, "the count starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web(ctx, "nothing was logged as an error", ["console", "error"], {
    includes: ["Errors: 0"],
  });
}
