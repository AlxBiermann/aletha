import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The sessions of the drivers besides the browser that a run uses through `ctx.aletha`: closed at
// the run's end and by `aletha verify cleanup` after a killed run.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");

const temps: string[] = [];
/** Process groups a killed run stranded; stopped here if the test failed before the cleanup. */
const stranded: number[] = [];

afterEach(() => {
  for (const pid of stranded.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Whether `pid` runs and is no zombie. */
function alive(pid: number): boolean {
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return /^[^Z\s]/.test(stdout.trim());
}

/** The fixture skill and app in a temp folder, with a driver whose body is `body`. */
function setup(body: string, app: (text: string) => string = (text) => text) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "aletha-run-sessions-")));
  temps.push(parent);
  cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  const driver = `export default async function drive(ctx, app) {
  const aletha = (args, expect) => ctx.aletha(["drive", ...args, "--session", ctx.session], expect);
  const tty = (...command) => ctx.aletha(["drive", "tty", "start", "--session", ctx.session, "--", ...command]);
${body}
}
`;
  writeFileSync(join(parent, "verify-ok/drivers/counter.mjs"), driver);
  const file = join(parent, "verify-ok/app.mjs");
  writeFileSync(file, app(readFileSync(file, "utf8")));
  mkdirSync(join(parent, "tmp"));
  const target = ["--skill", "verify-ok", "--root", "app"];
  const options = { cwd: parent, env: { ...process.env, TMPDIR: join(parent, "tmp") } };
  const verify = (...args: string[]) => {
    const command = [BIN, "verify", ...args, ...target];
    const result = spawnSync(process.execPath, command, { ...options, encoding: "utf8" });
    return { code: result.status, out: result.stdout + result.stderr };
  };
  return { parent, target, options, verify };
}

const titles = (out: string) => [...out.matchAll(/^## (close .*)$/gm)].map(([, title]) => title);
const sessionIn = (out: string) => /--session (verify-ok-counter-[0-9a-f]{8})/.exec(out)?.[1] ?? "";
const cache = (parent: string, session: string) =>
  join(parent, "app/.aletha/.cache/drive", session);

describe("aletha verify drive: the sessions of the drivers a run used", () => {
  it("closes the terminal and the HTTP session it used, and shows no secret header", () => {
    const run = setup(`
  await aletha(["http", "GET", app.url, "--header", "Authorization: Bearer s3cret"]);
  await tty("sh", "-c", "echo ready; read x");
  await aletha(["tty", "wait", "^ready$"]);`);
    const { code, out } = run.verify("drive", "counter");
    expect(out).toMatch(/verify drive counter: ok\n$/);
    expect(code).toBe(0);
    expect(titles(out)).toEqual([
      "close the HTTP session",
      "close the terminal session",
      "close the browser session",
    ]);
    expect(out).toContain('--header "authorization: ***"');
    expect(out).not.toContain("s3cret");
    expect(out).toMatch(/\| closed: session verify-ok-counter-[0-9a-f]{8}\n/);
    expect(existsSync(join(cache(run.parent, sessionIn(out)), "tty-state.json"))).toBe(false);
  });

  it("starts without the values an earlier, killed run left in the HTTP session", () => {
    const run = setup(`
  await aletha(["http", "GET", app.url + "/%{id}"], { exit: 1, includes: ["saved: nothing"] });`);
    const session = sessionIn(run.verify("drive", "counter").out);
    const folder = cache(run.parent, session);
    mkdirSync(folder, { recursive: true });
    const saved = [{ name: "id", value: 1, secret: false }];
    const state = { schema: 1, cookies: [], saved };
    writeFileSync(join(folder, "http-session.json"), JSON.stringify(state));
    expect(run.verify("drive", "counter").out).toMatch(/verify drive counter: ok\n$/);
  });

  it("passes on a database URL named ALETHA_DB_…, no other one, and not into a terminal", () => {
    const run = setup(`
  const shown = 'echo "[$ALETHA_DB_URL] [$DATABASE_URL]"';
  await ctx.run("sh", ["-c", shown], { includes: ["[from-caller] []"] });
  await tty("sh", "-c", shown);
  await aletha(["tty", "wait", "^\\\\[\\\\] \\\\[\\\\]$"]);`);
    Object.assign(run.options.env, { ALETHA_DB_URL: "from-caller", DATABASE_URL: "secret" });
    expect(run.verify("drive", "counter").out).toMatch(/verify drive counter: ok\n$/);
  });

  it("drives an app without an address: launch resolves to url null", () => {
    const run = setup(`  if (app.url !== null) ctx.fail("url: " + app.url);`, (text) =>
      text.replace("url: server.match[1]", "url: null"),
    );
    expect(run.verify("drive", "counter").out).toMatch(/verify drive counter: ok\n$/);
  });
});

describe("aletha verify cleanup: the terminal of a drive that was killed", () => {
  it("ends the terminal's command and holder", async () => {
    const run = setup(`
  await tty("sh", "-c", "echo pid $$; read x");
  await aletha(["tty", "wait", "^pid"]);
  await aletha(["tty", "screen"]);
  console.log("driving");
  await new Promise(() => {});`);
    const command = [BIN, "verify", "drive", "counter", ...run.target];
    const cli = spawn(process.execPath, command, run.options);
    let out = "";
    await new Promise<void>((driving) => {
      cli.stdout.setEncoding("utf8").on("data", (text: string) => {
        out += text;
        if (out.includes("| driving\n")) driving();
      });
      cli.on("close", () => {
        driving();
      });
    });
    const shell = Number(/^\| \| pid (\d+)$/m.exec(out)?.[1]);
    const file = join(cache(run.parent, sessionIn(out)), "tty-state.json");
    const { pid } = JSON.parse(readFileSync(file, "utf8")) as { pid: number };
    stranded.push(shell, pid);
    const ended = new Promise((done) => cli.on("close", done));
    cli.kill("SIGKILL");
    await ended;
    expect([alive(shell), alive(pid)]).toEqual([true, true]);
    const { code, out: report } = run.verify("cleanup");
    expect(report).toMatch(/^closed session verify-ok-counter-[0-9a-f]{8} of aletha-verify-/m);
    expect([code, alive(shell), alive(pid)]).toEqual([0, false, false]);
  });
});
