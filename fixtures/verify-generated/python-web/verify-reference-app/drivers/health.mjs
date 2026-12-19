// Health: GET /api/health answers {"ok":true}, read in the browser as a monitor would see it.
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  await web("open the health route", ["open", `${app.url}/api/health`]);
  const { out } = await web("the route answers ok", ["snapshot"], { includes: ['{\\"ok\\":true}'] });
  // Chromium shows a JSON body as one quoted line of text; anything else (a 404's
  // {"detail":"Not Found"}, an extra field, an HTML page) is a different snapshot.
  const lines = out.split("\n").filter((line) => line.trim() !== "");
  const body = lines.length === 1 && /^- generic(?: \[active\])? \[ref=\w+\]: (.*)$/.exec(lines[0].trim());
  if (!body || body[1] !== '"{\\"ok\\":true}"') {
    ctx.fail(`expected the single line "{\\"ok\\":true}", the page shows:\n${out}`);
  }
}
