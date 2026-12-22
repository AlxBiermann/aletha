// The route's users are programs, so it is requested without a browser. Prints one line per answer:
// status, content type, Allow header, and the start of the body.
const REQUEST =
  "const [method, url] = process.argv.slice(1); " +
  "const r = await fetch(url, { method }); " +
  'const [type, allow] = ["content-type", "allow"].map((name) => r.headers.get(name)); ' +
  "console.log(`status=${r.status} type=${type} allow=${allow} body=${(await r.text()).slice(0, 80)};`);";

export default async function drive(ctx, app) {
  const request = (label, method, expected) =>
    ctx.run("node", ["--input-type=module", "-e", REQUEST, method, `${app.url}/api/health`], {
      label,
      includes: [expected],
    });
  await request("GET answers ok as JSON", "GET", 'status=200 type=application/json allow=null body={"ok":true};');
  await request("POST is refused", "POST", "status=405 type=text/html; charset=UTF-8 allow=GET ");
}
