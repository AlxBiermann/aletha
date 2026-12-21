// Prints one line: status, content type, Allow header, body as JSON.
const REQUEST = `const r = await fetch(process.argv[1], { method: process.argv[2] });
console.log(r.status, r.headers.get("content-type"), r.headers.get("allow"), JSON.stringify(await r.text()));`;

export default async function drive(ctx, app) {
  const request = (label, method, line) =>
    ctx.run(
      "node",
      ["--input-type=module", "-e", REQUEST, `${app.url}/api/health`, method],
      { label, includes: [line] },
    );
  await request("the route reports a healthy app", "GET", '200 application/json null "{\\"ok\\":true}"');
  await request("another method is refused", "POST", "405 text/plain; charset=utf-8 GET, HEAD ");
}
