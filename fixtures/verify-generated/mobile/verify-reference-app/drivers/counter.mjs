import { mobile, noCrash, restart, screen } from "../app.mjs";

export default async function drive(ctx) {
  await screen(ctx, "the count starts at 0");
  await mobile(ctx, "tap the counter", ["tap", "Count: 0"]);
  await screen(ctx, "the count is 1", { count: 1 });
  await mobile(ctx, "tap the counter again", ["tap", "Count: 1"]);
  await screen(ctx, "the count is 2", { count: 2 });
  await mobile(ctx, "save the counted state", ["screenshot", "--name", "counter-two"]);
  await restart(ctx);
  await screen(ctx, "the count starts over");
  await noCrash(ctx);
}
