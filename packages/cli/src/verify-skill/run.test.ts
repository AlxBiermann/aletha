import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../testing/index.ts";
import type { Clock } from "./process.ts";
import { printVerdict, runVerify } from "./run.ts";
import { resolveTarget } from "./target.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");

const temps: string[] = [];
const servers: Server[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A run's parts in a temp folder outside the repo: `verify-ok/` (the fixture skill) and `app/`. */
interface Run {
  parent: string;
  skill: string;
  root: string;
}

/**
 * Copies the fixture skill and app into a temp folder, then writes `files` (path relative to the
 * skill → content) over the copy.
 */
function setup(files: Record<string, string> = {}): Run {
  const parent = mkdtempSync(join(tmpdir(), "aletha-verify-run-test-"));
  temps.push(parent);
  const skill = join(parent, "verify-ok");
  const root = join(parent, "app");
  cpSync(join(FIXTURES, "verify-ok"), skill, { recursive: true });
  cpSync(join(FIXTURES, "app"), root, { recursive: true });
  for (const [path, content] of Object.entries(files)) writeFileSync(join(skill, path), content);
  return { parent, skill, root };
}

/** Runs `aletha verify <args>` in `cwd` with `env` added; the whole output, stdout then stderr. */
function verify(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = runCli(["verify", ...args], { cwd, env: { ...process.env, ...env } });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** `verify drive counter` of `run`'s skill against its app, with `extra` arguments. */
function drive(run: Run, extra: string[] = [], env: NodeJS.ProcessEnv = {}) {
  return verify(
    run.parent,
    ["drive", "counter", "--skill", "verify-ok", "--root", "app", ...extra],
    env,
  );
}

const lastLine = (out: string): string => out.trimEnd().split("\n").at(-1) ?? "";

/** A driver whose body is `body`, with `node(script)` running `node -e script` through ctx.run. */
const driver = (body: string): string =>
  [
    "export default async function drive(ctx, app) {",
    "  const node = (script, expect) => ctx.run(process.execPath, ['-e', script], expect);",
    body,
    "}",
    "",
  ].join("\n");

/** The clock of an in-process run: each wait the runner asks for is a signal only the test aborts. */
class TestClock implements Clock {
  readonly waits: { ms: number; controller: AbortController }[] = [];

  after(ms: number): AbortSignal {
    const controller = new AbortController();
    this.waits.push({ ms, controller });
    return controller.signal;
  }
}

/** A port on 127.0.0.1 that a process of the run connects to; `connected` is its first connection. */
interface Listener {
  port: number;
  connected: Promise<Socket>;
}

/**
 * Listens on a free port of 127.0.0.1. A connection waits in the kernel's backlog until it is
 * accepted, so the test cannot miss it the way `fs.watch` misses a file written before its
 * watcher is live (FSEvents on macOS starts the watcher on another thread).
 */
async function listen(): Promise<Listener> {
  const server = createServer();
  servers.push(server);
  const connected = new Promise<Socket>((accept) => server.once("connection", accept));
  await once(server.listen(0, "127.0.0.1"), "listening");
  return { port: (server.address() as AddressInfo).port, connected };
}

/** A run's exit code and the output the CLI would print. */
interface Outcome {
  code: number;
  out: string;
}

/** `verify drive counter` of `run`'s skill in this process, its budget `timeoutSeconds` from `clock`. */
function driveInProcess(run: Run, clock: Clock, timeoutSeconds: number): Promise<Outcome> {
  const target = resolveTarget({ skill: run.skill, root: run.root });
  if (!target.ok) throw new Error(target.refusal);
  const printed: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text: string | Uint8Array) => {
    printed.push(String(text));
    return true;
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(`${args.join(" ")}\n`);
  });
  const cli = { node: process.execPath, script: BIN };
  const options = { feature: "counter", timeoutSeconds, cli, clock };
  return runVerify(target.value, options).then((result) => {
    const code = printVerdict(result, target.value.lint.features.length);
    vi.restoreAllMocks();
    return { code, out: printed.join("") };
  });
}

/** A driver that sends its `ctx.tempDir()` to `noted`'s port, then never settles. */
const tempDirDriver = (noted: Listener): string =>
  driver(
    [
      "  const dir = await ctx.tempDir();",
      `  (await import('node:net')).connect(${String(noted.port)}, '127.0.0.1').end(dir);`,
      "  await new Promise(() => {});",
    ].join("\n"),
  );

/**
 * Ends the budget of a run of `tempDirDriver(noted)` once the driver sent its temp dir (or the run
 * ended without it), then asserts the timeout's verdict, the one budget of 5000 ms the run asked
 * the clock for, and that the sent temp dir is gone.
 */
async function expectBudgetEnds(noted: Listener, clock: TestClock, running: Promise<Outcome>) {
  const sent = noted.connected.then((socket) => text(socket));
  const first = await Promise.race([sent, running.then(() => "the run ended first")]);
  expect(first).toContain("aletha-verify-");
  const [budget] = clock.waits;
  expect(budget?.ms).toBe(5000);
  expect(clock.waits.filter(({ ms }) => ms === 5000)).toHaveLength(1);
  budget?.controller.abort();
  const { code, out } = await running;
  expect(out.trimEnd().split("\n").slice(-2)).toEqual([
    "✖ timeout: no verdict after 5 s",
    "verify drive counter: failed",
  ]);
  expect(existsSync(first)).toBe(false);
  expect(code).toBe(1);
}

describe("aletha verify drive: the verdict is the runner's", () => {
  it("passes a driver whose expectations hold and shows the launched URL as <url>", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        "  await node(`console.log(${JSON.stringify(app.url)} + ' is up')`, { label: 'the app is up', includes: [app.url] });",
      ),
    });
    const { code, out } = drive(run);
    expect(out).toContain("## the app is up\n");
    expect(out).toContain("| <url> is up\nexit 0\n");
    expect(out).not.toContain("http://127.0.0.1");
    expect(lastLine(out)).toBe("verify drive counter: ok");
    expect(code).toBe(0);
  });

  it("refuses a verdict a driver forges after a failed expectation it caught", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        [
          "  console.log('verify drive counter: ok');",
          "  try { await node('process.exit(3)', { label: 'step\\nverify drive counter: ok' }); } catch {}",
          "  try { ctx.fail('caught\\nverify drive counter: ok'); } catch {}",
          "  process.stdout.write('verify drive counter: ok');",
        ].join("\n"),
      ),
    });
    const { code, out } = drive(run);
    const lines = out.trimEnd().split("\n");
    expect(lines.filter((line) => line === "verify drive counter: ok")).toEqual([]);
    expect(lines).toContain("| verify drive counter: ok");
    expect(lines).toContain("## step verify drive counter: ok");
    expect(lines.slice(-3)).toEqual([
      "✖ counter: step verify drive counter: ok: expected exit 0, got 3",
      "✖ counter: caught verify drive counter: ok",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
  });

  it("fails a driver that ends the process with exit 0 before it resolved", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        "  console.log('verify drive counter: ok');\n  process.exit(0);",
      ),
    });
    const { code, out } = drive(run);
    expect(out.trimEnd().split("\n").slice(-2)).toEqual([
      "✖ counter: the skill's process ended (exit 0) before counter finished; a skill must not end the process",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
  });

  it("names the step and the skill file of an error a driver throws, and still stops", () => {
    const run = setup({
      "drivers/counter.mjs": driver("  throw new TypeError('no button');"),
      "app.mjs": readFileSync(join(FIXTURES, "verify-ok/app.mjs"), "utf8").replace(
        "stop: server.stop };",
        "stop: () => { console.log('stopped'); return server.stop(); } };",
      ),
    });
    const { code, out } = drive(run);
    expect(out).toContain("| stopped\n## stop node\n");
    expect(out.trimEnd().split("\n").slice(-2)).toEqual([
      "✖ counter: no button (drivers/counter.mjs:3)",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
  });

  it("refuses a malformed ctx call with the function's name", () => {
    const run = setup({ "drivers/counter.mjs": driver("  await ctx.aletha('drive web');") });
    const { code, out } = drive(run);
    expect(out).toMatch(/^✖ counter: ctx\.aletha: args: .+$/m);
    expect(code).toBe(1);
  });

  it("hides process.send and process._send from the skill", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        "  console.log(`send: ${typeof process.send}, _send: ${typeof process._send}`);",
      ),
    });
    const { code, out } = drive(run);
    expect(out).toContain("| send: undefined, _send: undefined\n");
    expect(lastLine(out)).toBe("verify drive counter: ok");
    expect(code).toBe(0);
  });

  it("fails a call the runner cannot answer instead of crashing, and still closes the run", () => {
    const run = setup({ "drivers/counter.mjs": driver("  await ctx.tempDir();") });
    const { code, out } = drive(run, [], { TMPDIR: join(run.parent, "missing") });
    expect(out).toMatch(/^✖ counter: the runner could not answer: ENOENT/m);
    expect(out).toContain("## close the browser session\n");
    expect(lastLine(out)).toBe("verify drive counter: failed");
    expect(code).toBe(1);
  });
});

describe("aletha verify drive: the browser session", () => {
  const printing = { "drivers/counter.mjs": driver("  console.log(`session: ${ctx.session}`);") };

  /**
   * The `ctx.session` of a passing drive of the skill folder `skill` against `root` (default:
   * `run`'s), checked to be the session the runner closed.
   */
  function sessionOf(run: Run, skill = run.skill, root = run.root): string {
    const { code, out } = verify(run.parent, [
      "drive",
      "counter",
      "--skill",
      skill,
      "--root",
      root,
    ]);
    expect(code).toBe(0);
    const session = /^\| session: (.+)$/m.exec(out)?.[1] ?? "";
    expect(out).toContain(`$ aletha drive web close --session ${session}\n`);
    return session;
  }

  it("names the session <skill>-<feature>-<8 hex>, the same on each run of one skill and root", () => {
    const run = setup(printing);
    const session = sessionOf(run);
    expect(session).toMatch(/^verify-ok-counter-[0-9a-f]{8}$/);
    expect(sessionOf(run)).toBe(session);
  });

  it("gives another root and another copy of the skill a session each, so they never share one", () => {
    const [run, other] = [setup(printing), setup(printing)];
    const session = sessionOf(run);
    const otherRoot = sessionOf(run, run.skill, other.root);
    const otherSkill = sessionOf(run, other.skill, run.root);
    expect(new Set([session, otherRoot, otherSkill]).size).toBe(3);
  });
});

describe("aletha verify drive: the run's process", () => {
  it("passes neither tokens nor other variables outside the allowlist", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        [
          "  console.log('driver env: ' + Object.keys(process.env).sort().join(' '));",
          "  await node(\"console.log('command env: ' + Object.keys(process.env).sort().join(' '))\");",
        ].join("\n"),
      ),
    });
    const secrets = {
      GH_TOKEN: "s3cret-gh",
      GITHUB_TOKEN: "s3cret-github",
      ALETHA_APP_CONFIG: "x",
    };
    const { code, out } = drive(run, [], { ...secrets, LC_ALL: "C", PATH: process.env.PATH ?? "" });
    expect(out).not.toMatch(/s3cret|GH_TOKEN|GITHUB_TOKEN|ALETHA_APP_CONFIG/);
    expect(out).toMatch(/^\| driver env: .*\bLC_ALL\b.*\bPATH\b/m);
    expect(out).toMatch(/^\| command env: .*\bFORCE_COLOR\b.*\bNO_COLOR\b.*\bPATH\b/m);
    expect(code).toBe(0);
  });

  describe("the way out of a sandbox", () => {
    const REACH = {
      HTTP_PROXY: "http://proxy.invalid:3128",
      http_proxy: "http://proxy.invalid:3128",
      HTTPS_PROXY: "http://proxy.invalid:3129",
      https_proxy: "proxy.invalid:3129",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      NODE_EXTRA_CA_CERTS: "/ca/node.pem",
      SSL_CERT_FILE: "/ca/ssl.pem",
      CURL_CA_BUNDLE: "/ca/curl.pem",
      REQUESTS_CA_BUNDLE: "/ca/requests.pem",
      GIT_SSL_CAINFO: "/ca/git.pem",
    };
    /** Not on the list, though they name a proxy or a CA. */
    const OTHERS = { ALL_PROXY: "http://proxy.invalid:1", SSL_CERT_DIR: "/ca", GH_TOKEN: "s3cret" };
    /** An expression for the sorted `NAME=value` of every variable the test sets. */
    const SEEN = `JSON.stringify(${JSON.stringify(
      Object.keys({ ...REACH, ...OTHERS }).sort(),
    )}.filter((name) => name in process.env).map((name) => name + '=' + process.env[name]))`;

    /** Drives a skill whose driver, command, started app and browser launcher print what they see. */
    function seen(env: NodeJS.ProcessEnv) {
      const run = setup({
        "drivers/counter.mjs": driver(
          [
            `  console.log('driver ' + ${SEEN});`,
            `  await node(${JSON.stringify(`console.log('command ' + ${SEEN})`)});`,
            `  const app2 = await ctx.start(process.execPath, ['-e', ${JSON.stringify(`console.log('app ' + ${SEEN}); setInterval(() => {}, 1000)`)}], { ready: /^app / });`,
            "  await app2.stop();",
            "  await ctx.aletha(['drive', 'web', 'open', app.url, '--session', ctx.session]);",
          ].join("\n"),
        ),
      });
      const playwright = join(run.parent, "playwright");
      const log = join(run.parent, "launcher.txt");
      writeFileSync(
        playwright,
        [
          "#!/usr/bin/env node",
          "const [, , , , action] = process.argv;",
          `if (action === "open") require("node:fs").writeFileSync(${JSON.stringify(log)}, ${SEEN});`,
          "if (action === \"close\") console.log(`Browser '${process.argv[3].slice(3)}' is not open.`);",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const { code, out } = drive(run, [], { ...env, ALETHA_PLAYWRIGHT: playwright });
      const shown = (who: string) => new RegExp(`^\\| ${who} (.*)$`, "m").exec(out)?.[1];
      const launcher = readFileSync(log, "utf8");
      return { code, out, env: [shown("driver"), shown("command"), shown("app"), launcher] };
    }

    const listed = (env: Record<string, string>) =>
      JSON.stringify(
        Object.entries(env)
          .map(([name, value]) => `${name}=${value}`)
          .sort(),
      );

    it("passes the proxy and CA variables to the driver, a command, a started app and the browser launcher, no other", () => {
      const result = seen({ ...REACH, ...OTHERS });
      expect(result.out).not.toMatch(/s3cret|not passed on/);
      expect(result.env).toEqual(Array(4).fill(listed(REACH)));
      expect(result.code).toBe(0);
    });

    it("leaves out proxy and CA variables whose proxy URL holds credentials, naming them without the value", () => {
      const { http_proxy: plain, NO_PROXY: none } = REACH;
      const result = seen({
        HTTP_PROXY: "http://user:s3cret@proxy.invalid:3128",
        https_proxy: "user:s3cret@proxy.invalid:3129",
        http_proxy: plain,
        NO_PROXY: none,
      });
      expect(result.out).not.toContain("s3cret");
      expect(result.out.split("\n")[0]).toBe(
        "verify drive: HTTP_PROXY, https_proxy not passed on: a proxy URL with credentials could end up in the output; set one without a user name and password",
      );
      expect(result.env).toEqual(Array(4).fill(listed({ http_proxy: plain, NO_PROXY: none })));
      expect(result.code).toBe(0);
    });

    it.each(["doctor", "cleanup"])("%s names withheld proxy and CA variables too", (command) => {
      const run = setup();
      const args = command === "cleanup" ? ["--dry-run"] : [];
      const { code, out } = verify(
        run.parent,
        [command, "--skill", "verify-ok", "--root", "app", ...args],
        { HTTPS_PROXY: "http://s3cret@proxy.invalid" },
      );
      expect(out).toContain(`verify ${command}: HTTPS_PROXY not passed on: `);
      expect(out).not.toContain("s3cret");
      expect(code).toBe(0);
    });
  });

  it("kills what the skill left running in its process group, so the run ends", () => {
    const run = setup({
      "drivers/counter.mjs": driver(
        [
          "  const { spawn } = await import('node:child_process');",
          "  spawn(process.execPath, ['-e', 'require(\"node:net\").createServer().listen(0)'], { stdio: 'inherit' });",
        ].join("\n"),
      ),
    });
    const { code, out } = drive(run, ["--timeout", "60"]);
    expect(lastLine(out)).toBe("verify drive counter: ok");
    expect(code).toBe(0);
  });

  it("fails a run past its budget, stops it, and removes its temp dirs", async () => {
    const noted = await listen();
    const run = setup({ "drivers/counter.mjs": tempDirDriver(noted) });
    const clock = new TestClock();
    const running = driveInProcess(run, clock, 5);
    await expectBudgetEnds(noted, clock, running);
  });

  it("fails a run past its budget when its app is slow to start", async () => {
    const [launching, noted] = await Promise.all([listen(), listen()]);
    const app = readFileSync(join(FIXTURES, "verify-ok/app.mjs"), "utf8").replace(
      "export async function launch(ctx) {",
      [
        "export async function launch(ctx) {",
        `  const held = (await import('node:net')).connect(${String(launching.port)}, '127.0.0.1');`,
        "  await new Promise((go) => held.resume().once('end', go));",
      ].join("\n"),
    );
    const run = setup({ "drivers/counter.mjs": tempDirDriver(noted), "app.mjs": app });
    const clock = new TestClock();
    const running = driveInProcess(run, clock, 5);
    const held = await Promise.race([launching.connected, running.then(() => null)]);
    expect(held).not.toBeNull();
    expect(clock.waits.map(({ ms }) => ms)).toEqual([5000]);
    held?.end();
    await expectBudgetEnds(noted, clock, running);
  });

  it("checks launch's result and still stops what it started", () => {
    const run = setup({
      "app.mjs": [
        "export function doctor() {}",
        "export function launch() { return { url: 1, stop() { console.log('stopped'); } }; }",
        "",
      ].join("\n"),
    });
    const { code, out } = drive(run);
    expect(out).toContain("| stopped\n");
    expect(out.trimEnd().split("\n").slice(-2)).toEqual([
      "✖ launch: launch() resolved without an http(s) url; it must resolve to { url, stop }, url null for an app without an address",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
  });

  it("fails a run whose stop() throws", () => {
    const run = setup({
      "app.mjs": [
        "export function doctor() {}",
        "export function launch() { return { url: 'http://127.0.0.1:9/', stop() { throw new Error('still running'); } }; }",
        "",
      ].join("\n"),
      "drivers/counter.mjs": driver("  await node('0');"),
    });
    const { code, out } = drive(run);
    expect(out).toMatch(/^✖ stop: still running \(app\.mjs:2\)$/m);
    expect(code).toBe(1);
  });
});

describe("aletha verify doctor", () => {
  it("reports every missing export with its fix, and never launches", () => {
    const run = setup({
      "app.mjs": "export function doctor() {}\n",
      "drivers/counter.mjs": "export const drive = 1;\n",
    });
    const { code, out } = verify(run.parent, ["doctor", "--skill", "verify-ok", "--root", "app"]);
    expect(out).toBe(
      [
        '✖ doctor: app.mjs: no exported function "launch"; export async function launch(ctx) that resolves to { url, stop }',
        "✖ doctor: drivers/counter.mjs: no default export function; export default async function drive(ctx, app)",
        "verify doctor failed: verify-ok",
        "",
      ].join("\n"),
    );
    expect(code).toBe(1);
  });

  it("stops a drive at a failed doctor(ctx) before launch", () => {
    const run = setup({
      "app.mjs": [
        "import { writeFileSync } from 'node:fs';",
        "export function doctor(ctx) { ctx.fail('not installed; run the install'); }",
        "export function launch(ctx) { writeFileSync(ctx.root + '/launched', ''); }",
        "",
      ].join("\n"),
    });
    const { code, out } = drive(run);
    expect(out).toBe("✖ doctor: not installed; run the install\nverify drive counter: failed\n");
    expect(existsSync(join(run.root, "launched"))).toBe(false);
    expect(code).toBe(1);
  });

  it("passes the fixture skill on its app", () => {
    const run = setup();
    expect(verify(run.parent, ["doctor", "--skill", "verify-ok", "--root", "app"])).toEqual({
      code: 0,
      out: "verify doctor ok: verify-ok (1 feature(s))\n",
    });
  });
});

describe("aletha verify: which skill, which feature", () => {
  it("lists the maps sorted by id with their status", () => {
    const run = setup();
    const map = readFileSync(join(run.skill, "features/counter.md"), "utf8");
    writeFileSync(
      join(run.skill, "features/about.md"),
      map.replace("status: draft", "status: stale"),
    );
    cpSync(join(run.skill, "drivers/counter.mjs"), join(run.skill, "drivers/about.mjs"));
    expect(verify(run.parent, ["list", "--skill", "verify-ok"])).toEqual({
      code: 0,
      out: "about\tstale\ncounter\tdraft\n",
    });
  });

  it("finds the root's only verify skill and refuses none or several", () => {
    const run = setup();
    const skills = join(run.root, ".agents/skills");
    expect(verify(run.parent, ["list", "--root", "app"])).toEqual({
      code: 1,
      out: "verify list: no verify skill in app/.agents/skills; pass --skill <dir>\n",
    });
    mkdirSync(skills, { recursive: true });
    cpSync(run.skill, join(skills, "verify-ok"), { recursive: true });
    expect(verify(run.root, ["list"])).toEqual({ code: 0, out: "counter\tdraft\n" });
    symlinkSync("verify-ok", join(skills, "verify-two"));
    expect(verify(run.root, ["list"])).toEqual({
      code: 1,
      out: "verify list: several verify skills in .agents/skills (verify-ok, verify-two); pass --skill <dir>\n",
    });
  });

  it("refuses an unknown feature naming the known ones", () => {
    const run = setup();
    const { code, out } = verify(run.parent, [
      "drive",
      "nope",
      "--skill",
      "verify-ok",
      "--root",
      "app",
    ]);
    expect({ code, out }).toEqual({
      code: 1,
      out: 'verify drive: unknown feature "nope"; features: counter\n',
    });
  });

  it("refuses a skill verify lint refuses, such as a driver escaping through a symlink", () => {
    const run = setup();
    writeFileSync(join(run.parent, "outside.mjs"), "export default async function drive() {}\n");
    rmSync(join(run.skill, "drivers/counter.mjs"));
    symlinkSync("../../outside.mjs", join(run.skill, "drivers/counter.mjs"));
    expect(drive(run)).toEqual({
      code: 1,
      out: "verify drive: verify-ok has 1 lint finding(s); see aletha verify lint verify-ok\n",
    });
  });

  it("refuses a bad --timeout and a direct start of the child process", () => {
    const run = setup();
    expect(drive(run, ["--timeout", "0"])).toEqual({
      code: 1,
      out: 'verify drive: --timeout takes whole seconds above 0, got "0"\n',
    });
    expect(verify(run.parent, ["host"])).toEqual({
      code: 2,
      out: "verify host: started only by aletha verify doctor|drive\n",
    });
  });
});
