/** Requests argv[2] with method argv[1] and prints status, content type and body as JSON. */
const REQUEST = `const r = await fetch(process.argv[2], { method: process.argv[1] }); console.log(r.status, r.headers.get("content-type"), JSON.stringify(await r.text()));`;

export default async function drive(ctx, app) {
  const request = (method, expect) =>
    ctx.run("node", ["--input-type=module", "-e", REQUEST, method, `${app.url}/api/health`], expect);
  await request("GET", {
    label: "GET /api/health answers ok as JSON",
    includes: ['200 application/json "{\\"ok\\":true}"'],
  });
  await request("POST", {
    label: "POST /api/health is not allowed",
    includes: ['405 null ""'],
  });
}
