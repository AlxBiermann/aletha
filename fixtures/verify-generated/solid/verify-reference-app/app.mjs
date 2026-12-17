import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// A deletion changes the parent directory's timestamp, not the remaining files.
function newer(path, built) {
  const stat = statSync(path);
  return (
    stat.mtimeMs > built ||
    (stat.isDirectory() && readdirSync(path).some((name) => newer(join(path, name), built)))
  );
}

export function doctor(ctx) {
  const inputs = ["index.html", "src", "vite.config.js", "package.json", "pnpm-lock.yaml"];
  const required = ["src/index.jsx", "src/App.jsx", "src/styles.css", "pnpm-workspace.yaml"];
  for (const file of [...inputs, ...required]) {
    if (!existsSync(join(ctx.root, file))) ctx.fail(`missing ${file}; run git restore -- ${file}`);
  }
  const installed = [
    ".bin/vite",
    "vite/bin/vite.js",
    "solid-js/package.json",
    "vite-plugin-solid/package.json",
  ];
  for (const file of installed) {
    if (!existsSync(join(ctx.root, "node_modules", file))) {
      ctx.fail(`missing node_modules/${file}; run pnpm install --frozen-lockfile`);
    }
  }

  const index = join(ctx.root, "dist/index.html");
  if (!existsSync(index)) ctx.fail("missing dist/index.html; run pnpm run build");
  const built = statSync(index).mtimeMs;
  for (const input of inputs) {
    if (newer(join(ctx.root, input), built)) ctx.fail(`${input} changed; run pnpm run build`);
  }
  const html = readFileSync(index, "utf8");
  for (const [, asset] of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    if (!existsSync(join(ctx.root, "dist", asset))) {
      ctx.fail(`missing dist/${asset}; run pnpm run build`);
    }
  }
}

export async function launch(ctx) {
  const server = await ctx.start(
    "pnpm",
    ["run", "preview", "--host", "127.0.0.1", "--port", "0", "--strictPort"],
    { ready: /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/ },
  );
  return { url: server.match[1], stop: server.stop };
}
