// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

const BINARY = "target/debug/reference-web";
/** `cargo build` rewrites this file on every run; the binary only when it compiled something. */
const STAMP = "target/debug/reference-web.d";
/** What `cargo build` reads: a file, or a folder with everything below it. */
const INPUTS = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "crates"];

/** Every path of `path` itself and, for a folder, of all files and folders below it. */
function* walk(path) {
  yield path;
  if (!statSync(path).isDirectory()) return;
  for (const entry of readdirSync(path)) yield* walk(join(path, entry));
}

/** Runs a command that may fail and resolves to whether it exited 0. */
async function succeeds(ctx, label, command) {
  const { out } = await ctx.run("sh", ["-c", '"$@"; echo "exit: $?"', "sh", ...command], {
    label,
    includes: ["exit: "],
  });
  return out.includes("exit: 0");
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export async function doctor(ctx) {
  const path = (process.env.PATH ?? "").split(delimiter);
  if (!path.some((folder) => existsSync(join(folder, "cargo")))) {
    ctx.fail("cargo is not on the PATH; install Rust with rustup (https://rustup.rs)");
  }
  const toolchain = ["env", "RUSTUP_AUTO_INSTALL=0", "cargo", "--version"];
  if (!(await succeeds(ctx, "the pinned toolchain is installed", toolchain))) {
    ctx.fail("the toolchain of rust-toolchain.toml is not installed; run rustup toolchain install");
  }
  const tree = "cargo tree --quiet --locked --offline -p reference-web --depth 0".split(" ");
  if (!(await succeeds(ctx, "the crates of Cargo.lock are fetched", tree))) {
    ctx.fail(
      "the crates are not fetched, or Cargo.lock does not match the manifests; run cargo fetch --locked",
    );
  }
  if (!existsSync(join(ctx.root, BINARY)) || !existsSync(join(ctx.root, STAMP))) {
    ctx.fail(`the app is not built (${BINARY}); run cargo build --locked`);
  }
  const built = statSync(join(ctx.root, STAMP)).mtimeMs;
  for (const input of INPUTS) {
    for (const file of walk(join(ctx.root, input))) {
      if (statSync(file).mtimeMs > built) {
        ctx.fail(`the build is older than ${file}; run cargo build --locked`);
      }
    }
  }
}

/** Starts the app as the repository's smoke.mjs does; it picks a free port and prints it. */
export async function launch(ctx) {
  const server = await ctx.start(
    "cargo",
    ["run", "--locked", "--quiet", "-p", "reference-web"],
    { ready: /^reference-web listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)$/ },
  );
  return { url: server.match[1], stop: server.stop };
}

/** `web(label, args, expect)`: one `aletha drive web` call in the session of this run. */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}

const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

/** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
export function texts(ctx, out, role) {
  const rows = [];
  for (const line of out.trimEnd().split("\n")) {
    if (/^ *- \/[a-z-]+: /.test(line)) continue; // a property, such as a link's `/url`
    const element = LINE.exec(line);
    if (!element) return ctx.fail(`cannot read the snapshot line: ${line}`);
    const [, { length: depth }, , name, text = ""] = element;
    for (const row of rows) {
      row.open &&= depth > row.depth;
      if (row.open && text) row.texts.push(text);
    }
    if (name === role) rows.push({ depth, open: true, texts: text ? [text] : [] });
  }
  return rows.map((row) => row.texts.join(" "));
}
