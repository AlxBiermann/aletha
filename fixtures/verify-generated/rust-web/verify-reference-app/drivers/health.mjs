const REQUEST = `
const [method, url] = process.argv.slice(1);
const response = await fetch(url, { method });
const type = response.headers.get("content-type");
console.log(response.status, type, JSON.stringify(await response.text()));
`;

export default async function drive(ctx, app) {
  const request = (label, method, answer) =>
    ctx.run("node", ["--input-type=module", "-e", REQUEST, method, `${app.url}/api/health`], {
      label,
      includes: [answer],
    });
  await request("the health check answers", "GET", '200 application/json "{\\"ok\\":true}"');
  await request("another method is refused", "POST", '405 null ""');
}
