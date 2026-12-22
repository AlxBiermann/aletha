import { browser } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the app", ["open", app.url]);
  await web("the count starts at 0", ["snapshot"], { includes: ['button "Count: 0"'] });

  await web("click the counter", ["click", 'role=button[name="Count: 0"]']);
  await web("the button shows 1", ["snapshot"], {
    includes: ['button "Count: 1"'],
    excludes: ['button "Count: 0"'],
  });
  await web("click the counter again", ["click", 'role=button[name="Count: 1"]']);
  await web("the button shows 2", ["snapshot"], {
    includes: ['button "Count: 2"'],
    excludes: ['button "Count: 1"'],
  });
  await web("picture of the count", ["screenshot", "--name", "counter-two"]);

  await web("load the page again", ["reload"]);
  await web("the count starts over", ["snapshot"], {
    includes: ['button "Count: 0"'],
    excludes: ['button "Count: 2"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
