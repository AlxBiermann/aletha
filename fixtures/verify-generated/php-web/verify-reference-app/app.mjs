// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const INSTALL = "composer install --no-scripts";

/** Read-only: PHP is there in the version the repository names, and vendor/ is what composer.lock says. */
export async function doctor(ctx) {
  const wanted = readFileSync(join(ctx.root, ".php-version"), "utf8").trim();
  const path = (process.env.PATH ?? "").split(delimiter);
  if (!path.some((folder) => folder && existsSync(join(folder, "php")))) {
    ctx.fail(`php is not on the PATH; install PHP ${wanted}`);
  }
  const { out } = await ctx.run("php", ["-r", "echo PHP_VERSION, PHP_EOL;"], {
    label: "the PHP version",
  });
  const [major, minor] = out.trim().split(".").map(Number);
  const [wantedMajor, wantedMinor] = wanted.split(".").map(Number);
  if (!(major > wantedMajor || (major === wantedMajor && minor >= wantedMinor))) {
    ctx.fail(`php is ${out.trim()}, the app needs ${wanted}; install PHP ${wanted}`);
  }

  const vendor = join(ctx.root, "vendor");
  const manifest = join(vendor, "composer/installed.json");
  if (!existsSync(join(vendor, "autoload.php")) || !existsSync(manifest)) {
    ctx.fail(`dependencies are not installed; run ${INSTALL}`);
  }
  const lock = JSON.parse(readFileSync(join(ctx.root, "composer.lock"), "utf8"));
  const installed = new Map(
    JSON.parse(readFileSync(manifest, "utf8")).packages.map((entry) => [entry.name, entry]),
  );
  const outdated = [...lock.packages, ...lock["packages-dev"]].filter(({ name, version }) => {
    const entry = installed.get(name);
    if (entry?.version !== version) return true;
    const folder = entry["install-path"]; // relative to vendor/composer, null for a metapackage
    return folder !== null && !existsSync(join(vendor, "composer", folder));
  });
  if (outdated.length > 0) {
    const names = outdated.map(({ name }) => name).join(", ");
    ctx.fail(`vendor/ does not match composer.lock (${names}); run ${INSTALL}`);
  }
}

/** Starts PHP's built-in server on a free port, as the repository's smoke.mjs does. */
export async function launch(ctx) {
  const server = await ctx.start("php", ["-S", "127.0.0.1:0", "-t", "public"], {
    ready: / Development Server \((http:\/\/127\.0\.0\.1:[1-9]\d*)\) started$/,
  });
  return { url: server.match[1], stop: server.stop };
}

/** `web(label, args, expect)` runs `aletha drive web <args>` in the run's browser session. */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}
