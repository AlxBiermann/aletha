// Driver of features/verify-drive.md: `trellis verify doctor|list|drive <feature>` running the
// fixture skill `verify-ok` against the fixture app with a real headless Chromium. Contract:
// ../SKILL.md.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  expectExact,
  makeTempDir,
  trellis,
} from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/app/index.html",
  "verify-skill/app-broken/index.html",
  "verify-skill/verify-ok/app.mjs",
  "verify-skill/verify-ok/drivers/counter.mjs",
  "verify-skill/verify-ok/features/counter.md",
];

const SKILL = "fixtures/verify-skill/verify-ok";
const APP = "fixtures/verify-skill/app";
const SESSION = "verify-ok-counter";
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");

/** Runs `trellis <args>` in `cwd`, prints the transcript, asserts exit, texts and the last line. */
function step({ label, args, cwd = ROOT, exit, includes = [], last }) {
  const { code, out } = trellis(args, cwd);
  console.log(`## ${label}`);
  console.log(`$ trellis ${args.join(" ")}${cwd === ROOT ? "" : "   (cwd: temp copy)"}`);
  process.stdout.write(out.endsWith("\n") || out === "" ? out : `${out}\n`);
  console.log(`exit ${code}`);
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!out.includes(text)) problems.push(`expected output to contain ${JSON.stringify(text)}`);
  }
  const lastLine = out.trimEnd().split("\n").at(-1);
  if (lastLine !== last)
    problems.push(
      `expected the last line ${JSON.stringify(last)}, got ${JSON.stringify(lastLine)}`,
    );
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
  return out;
}

/** No Playwright session of the run is left. */
function noSessionLeft() {
  const list = spawnSync(PLAYWRIGHT, ["cli", "list", "--all"], { encoding: "utf8", env: ENV });
  const out = `${list.stdout}${list.stderr}`;
  if (list.status !== 0 || !/### Browsers|\(no browsers\)/.test(out)) {
    throw new DriveFailure(`playwright cli list failed: exit ${list.status}`);
  }
  if (out.includes(`- ${SESSION}:`)) throw new DriveFailure(`session ${SESSION} survived the run`);
  console.log(`playwright cli list: no session ${SESSION}\n`);
}

/** A temp dir with `verify-ok/` (the fixture skill, `files` written over it) and `app/`. */
function copy(app, files) {
  const dir = makeTempDir();
  cpSync(join(ROOT, SKILL), join(dir, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "verify-skill", app), join(dir, "app"), { recursive: true });
  for (const [path, content] of Object.entries(files))
    writeFileSync(join(dir, "verify-ok", path), content);
  return dir;
}

/** The fixture driver that also makes a temp dir, notes it in the app copy and forges a verdict. */
const FORGING = readFileSync(join(ROOT, SKILL, "drivers/counter.mjs"), "utf8").replace(
  /^export default async function drive\(ctx, app\) \{$/m,
  [
    "export default async function drive(ctx, app) {",
    "  const { writeFileSync } = await import('node:fs');",
    "  writeFileSync(`${ctx.root}/temp-dir.txt`, await ctx.tempDir());",
    "  try { await forged(ctx, app); } catch {}",
    "  console.log('verify drive counter: ok');",
    "}",
    "async function forged(ctx, app) {",
  ].join("\n"),
);

function drivePassAndFail() {
  step({
    label: "a feature drives to a pass through a real browser",
    args: ["verify", "drive", "counter", "--skill", SKILL, "--root", APP],
    exit: 0,
    includes: ["## one click counts to 1", 'button "Count: 1"', "## close the browser session"],
    last: "verify drive counter: ok",
  });
  noSessionLeft();
  step({
    label: "a page whose button does not count fails the run in the feature's step",
    args: [
      "verify",
      "drive",
      "counter",
      "--skill",
      SKILL,
      "--root",
      "fixtures/verify-skill/app-broken",
    ],
    exit: 1,
    includes: [
      '✖ counter: one click counts to 1: expected output to contain "button \\"Count: 1\\""',
    ],
    last: "verify drive counter: failed",
  });
  noSessionLeft();
}

function driveForgedVerdict() {
  if (!FORGING.includes("forged(ctx, app)"))
    throw new DriveFailure("the fixture driver changed its signature");
  const dir = copy("app-broken", { "drivers/counter.mjs": FORGING });
  step({
    label: "a driver that catches the failure and prints the verdict line itself still fails",
    args: ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"],
    cwd: dir,
    exit: 1,
    includes: ["| verify drive counter: ok", "✖ counter: one click counts to 1: expected output"],
    last: "verify drive counter: failed",
  });
  const temp = readFileSync(join(dir, "app/temp-dir.txt"), "utf8");
  if (!/trellis-verify-/.test(temp) || existsSync(temp)) {
    throw new DriveFailure("the run's ctx.tempDir() dir was not removed");
  }
  console.log("the run's trellis-verify-* temp dir is gone\n");
  noSessionLeft();
}

function driveRefusals() {
  expectExact({
    label: "doctor passes on the fixture skill and app",
    args: ["verify", "doctor", "--skill", SKILL, "--root", APP],
    cwd: ROOT,
    exit: 0,
    out: "verify doctor ok: verify-ok (1 feature(s))\n",
  });
  expectExact({
    label: "list prints each feature with its map's status",
    args: ["verify", "list", "--skill", SKILL],
    cwd: ROOT,
    exit: 0,
    out: "counter\tdraft\n",
  });
  expectExact({
    label: "an unknown feature is refused naming the known ones",
    args: ["verify", "drive", "nope", "--skill", SKILL, "--root", APP],
    cwd: ROOT,
    exit: 1,
    out: 'verify drive: unknown feature "nope"; features: counter\n',
  });
  expectExact({
    label: "a root without a verify skill and no --skill is refused",
    args: ["verify", "list", "--root", APP],
    cwd: ROOT,
    exit: 1,
    out: `verify list: no verify skill in ${APP}/.agents/skills; pass --skill <dir>\n`,
  });
  expectExact({
    label: "an app.mjs without launch is refused with its fix",
    args: ["verify", "doctor", "--skill", "verify-ok", "--root", "app"],
    cwd: copy("app", { "app.mjs": "export async function doctor() {}\n" }),
    exit: 1,
    out: '✖ doctor: app.mjs: no exported function "launch"; export async function launch(ctx) that resolves to { url, stop }\nverify doctor failed: verify-ok\n',
  });
  const failing = [
    "import { writeFileSync } from 'node:fs';",
    "export function doctor(ctx) { ctx.fail('not installed; run the install'); }",
    "export function launch(ctx) { writeFileSync(`${ctx.root}/launched`, ''); }",
    "",
  ].join("\n");
  const dir = copy("app", { "app.mjs": failing });
  expectExact({
    label: "a failed doctor stops the run before launch",
    args: ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"],
    cwd: dir,
    exit: 1,
    out: "✖ doctor: not installed; run the install\nverify drive counter: failed\n",
  });
  if (existsSync(join(dir, "app/launched")))
    throw new DriveFailure("launch ran after a failed doctor");
}

export default function drive() {
  driveRefusals();
  drivePassAndFail();
  driveForgedVerdict();
}
