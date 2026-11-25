/** Prints `<status> <content type> <body>` of one request: `node -e <this> <url> <method>`. */
const REQUEST = `const r = await fetch(process.argv[1], { method: process.argv[2] }); console.log(r.status, r.headers.get("content-type"), await r.text());`;

export default async function drive(ctx, app) {
  const request = (label, method, expect) =>
    ctx.run("node", ["--input-type=module", "-e", REQUEST, `${app.url}/api/health`, method], {
      label,
      ...expect,
    });
  await request("GET answers that the app is up", "GET", {
    includes: ['200 application/json {"ok":true}'],
  });
  await request("a second GET answers the same", "GET", {
    includes: ['200 application/json {"ok":true}'],
  });
  await request("POST is refused", "POST", { includes: ["405 "], excludes: ['{"ok":true}'] });
}
