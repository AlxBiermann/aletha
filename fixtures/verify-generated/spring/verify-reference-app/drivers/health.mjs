// Prints the status, the content type and the body of one GET, a line each; follows no redirect.
const GET = `
const response = await fetch(process.argv[1], { redirect: "manual" });
console.log(response.status);
console.log(response.headers.get("content-type"));
console.log(await response.text());
`;
const EXPECTED = '200\napplication/json\n{"ok":true}';

export default async function drive(ctx, app) {
  const { out } = await ctx.run(
    process.execPath,
    ["--input-type=module", "-e", GET, `${app.url}/api/health`],
    { label: "ask for the health", includes: ['{"ok":true}'] },
  );
  if (out.trim() !== EXPECTED) {
    ctx.fail(`GET /api/health: expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(out.trim())}`);
  }
}
