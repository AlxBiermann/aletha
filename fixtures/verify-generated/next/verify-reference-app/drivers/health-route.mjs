// Drives the route handler /api/health as its users do: programs that send HTTP requests.
const REQUEST = `
const [url, method] = process.argv.slice(1);
const r = await fetch(url, { method });
console.log(r.status, r.headers.get("content-type"), JSON.stringify(await r.text()));
`;

export default async function drive(ctx, app) {
  const request = (label, method, answer) =>
    ctx.run("node", ["--input-type=module", "-e", REQUEST, `${app.url}/api/health`, method], {
      label,
      includes: [answer],
    });

  await request("GET says the app is up", "GET", '200 application/json "{\\"ok\\":true}"');
  await request("POST is refused", "POST", '405 null ""');
}
