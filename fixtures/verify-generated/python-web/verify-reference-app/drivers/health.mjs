export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("open the health route", ["open", `${app.url}/api/health`]);
  const { out } = await web("look at the answer", ["snapshot"]);
  // The browser shows a JSON body as one line of quoted text. Compare all of the page's lines,
  // refs and states removed, so that any other answer (a 404's {"detail":"Not Found"}) fails.
  const lines = out
    .split("\n")
    .filter((line) => line.trim().startsWith("- "))
    .map((line) => line.trim().replace(/ \[(?:ref=\w+|active|cursor=\w+)\]/g, ""));
  const expected = ['- generic: "{\\"ok\\":true}"'];
  if (JSON.stringify(lines) !== JSON.stringify(expected)) {
    ctx.fail(`expected the page to show only ${expected[0]}, got ${JSON.stringify(lines)}`);
  }
}
