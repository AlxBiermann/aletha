import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const install = "pnpm install --frozen-lockfile --ignore-scripts";
const build = "NG_CLI_ANALYTICS=false pnpm run build";
const browser = "dist/browser";

function newest(path) {
  const entry = statSync(path);
  let time = entry.mtimeMs;
  if (entry.isDirectory()) {
    for (const name of readdirSync(path)) time = Math.max(time, newest(join(path, name)));
  }
  return time;
}

export function doctor(ctx) {
  const file = (name) => statSync(join(ctx.root, name), { throwIfNoEntry: false });
  for (const name of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"]) {
    if (!file(name)?.isFile()) ctx.fail(`missing ${name}; restore it and run ${install}`);
  }
  const manifest = JSON.parse(readFileSync(join(ctx.root, "package.json"), "utf8"));
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (!file(`node_modules/${name}/package.json`)?.isFile()) {
      ctx.fail(`${name} is not installed; run ${install}`);
    }
  }
  const index = `${browser}/index.html`;
  const page = file(index);
  if (!page?.isFile()) ctx.fail(`missing ${index}; run ${build}`);
  const html = readFileSync(join(ctx.root, index), "utf8");
  const assets = [...html.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))"/g)];
  if (!assets.some(([, name]) => name.endsWith(".js"))) {
    ctx.fail(`no script in ${index}; run ${build}`);
  }
  let built = page.mtimeMs;
  for (const [, name] of assets) {
    const asset = file(`${browser}/${name}`);
    if (!asset?.isFile()) ctx.fail(`missing ${name}; run ${build}`);
    built = Math.min(built, asset.mtimeMs);
  }
  for (const name of ["src", "angular.json", "tsconfig.json", "package.json", "pnpm-lock.yaml"]) {
    if (!file(name)) ctx.fail(`missing ${name}; restore it and run ${build}`);
    if (newest(join(ctx.root, name)) > built) ctx.fail(`build predates ${name}; run ${build}`);
  }
}

// Like smoke.mjs, serve only the production browser files, but stay up for the runner.
const serve = `
  import { readFile } from "node:fs/promises";
  import { createServer } from "node:http";
  import { extname } from "node:path";
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
  const server = createServer(async (req, res) => {
    const path = req.url === "/" ? "/index.html" : req.url;
    if (!/^\\/[\\w.-]+\\.(html|js|css)$/.test(path)) return res.writeHead(404).end();
    const data = await readFile("." + path).catch(() => null);
    if (!data) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": types[extname(path)] }).end(data);
  });
  server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
`;

export async function launch(ctx) {
  doctor(ctx);
  const server = await ctx.start("node", ["--input-type=module", "-e", serve], {
    cwd: join(ctx.root, browser),
    ready: /^(http:\/\/127\.0\.0\.1:\d+)$/,
  });
  return { url: server.match[1], stop: server.stop };
}
