import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function modified(path) {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs;
}

export function doctor(ctx) {
  const { root } = ctx;
  const installed = modified(join(root, "node_modules/.modules.yaml"));
  const settings = modified(join(root, "pnpm-workspace.yaml"));
  const dependencies = ["vite/bin/vite.js", "vue/package.json", "@vitejs/plugin-vue/package.json"];
  const repair = "pnpm install --frozen-lockfile --config.optimistic-repeat-install=false";
  if (!settings) ctx.fail(`restore pnpm-workspace.yaml and run ${repair}`);
  if (
    !installed ||
    settings > installed ||
    dependencies.some((file) => !modified(join(root, "node_modules", file)))
  ) {
    ctx.fail(`dependencies missing or settings changed; run ${repair}`);
  }

  const index = join(root, "dist/index.html");
  const built = modified(index);
  if (!built) ctx.fail("missing dist/index.html; run pnpm run build");
  const html = readFileSync(index, "utf8");
  for (const [, asset] of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    if (!modified(join(root, "dist", asset))) ctx.fail(`missing dist/${asset}; run pnpm run build`);
  }

  for (const path of ["index.html", "src", "vite.config.js", "package.json", "pnpm-lock.yaml"]) {
    const time = modified(join(root, path));
    if (time === undefined) ctx.fail(`restore ${path} and run pnpm run build`);
    if (time > built) ctx.fail(`${path} changed; run pnpm run build`);
  }
  const src = join(root, "src");
  for (const file of readdirSync(src, { recursive: true })) {
    if (modified(join(src, file)) > built) ctx.fail(`src/${file} changed; run pnpm run build`);
  }
}

export async function launch(ctx) {
  const server = await ctx.start("pnpm", ["run", "preview", "--host", "127.0.0.1", "--port", "0"], {
    ready: /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/,
  });
  return { url: server.match[1], stop: server.stop };
}
