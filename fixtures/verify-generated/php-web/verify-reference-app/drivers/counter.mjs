import { browser } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  // Between slashes a name is a regular expression: the button's name changes with each click.
  const counter = "role=button[name=/^Count: /]";
  const counts = (label, n) => web(label, ["snapshot"], { includes: [`button "Count: ${n}"`] });

  await web("open the app", ["open", app.url]);
  await counts("the counter starts at 0", 0);
  await web("click the counter", ["click", counter]);
  await counts("it counted the click", 1);
  await web("click it again", ["click", counter]);
  await counts("it counted the second click", 2);
  await web("keep the state", ["screenshot", "--name", "counter"]);
  await web("load the page again", ["reload"]);
  await counts("the counter starts over", 0);
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
