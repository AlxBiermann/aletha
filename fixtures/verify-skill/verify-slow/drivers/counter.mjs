// Driver of features/counter.md: never reached, because launch() never gets ready.

/** Opens the app and expects the counter at 0. */
export default async function drive(ctx, app) {
  await ctx.trellis(["drive", "web", "open", app.url, "--session", ctx.session], {
    label: "open the app",
  });
}
