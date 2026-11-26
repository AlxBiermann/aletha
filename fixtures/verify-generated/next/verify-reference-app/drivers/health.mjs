// Drives the route handler /api/health: a program's interface, so no browser session.
export default async function drive(ctx, app) {
  const request = `const r = await fetch(process.argv[1], { method: process.argv[2] }); console.log(r.status, r.headers.get("content-type"), JSON.stringify(await r.text()));`;
  await ctx.run("node", ["--input-type=module", "-e", request, `${app.url}/api/health`, "GET"], {
    label: "GET /api/health answers ok",
    includes: ['200 application/json "{\\"ok\\":true}"'],
  });
  await ctx.run("node", ["--input-type=module", "-e", request, `${app.url}/api/health`, "POST"], {
    label: "POST /api/health is not allowed",
    includes: ['405 null ""'],
  });
}
