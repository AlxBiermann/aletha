import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { EvidenceRun } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { printVerdict, runVerify } from "./run.ts";
import { resolveTarget } from "./target.ts";

// `aletha verify drive` re-emits at column 0 the `artifact:` lines of the `drive web screenshot`,
// `video stop` and `trace stop` calls it ran itself, so `aletha evidence artifacts` registers a
// drive's media; every other `artifact:` line stays prefixed `| `.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");
const BUNDLE = ".aletha/evidence/1/evidence.json";

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and inside
// GitHub Actions GITHUB_HEAD_REF names this ticket's branch, not the temp repo's.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_HEAD_REF" && key !== "GITHUB_ACTIONS",
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/**
 * A stand-in for the Playwright executable that reads no environment (`verify drive` passes only
 * its allowlist on): it answers `close` as Playwright 1.65.1 does for a session that is not open,
 * writes the file of `screenshot --filename=`, of `video-start` on `video-stop` and of a
 * `tracing.stop({ path })`, and answers `snapshot` with a page whose text is an `artifact:` line.
 * It never starts a browser.
 */
function fakePlaywright(): string {
  const dir = tempDir("aletha-artifacts-pw-");
  const [exe, video] = [join(dir, "playwright"), join(dir, "video-path")];
  const script = [
    "#!/usr/bin/env node",
    'import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
    "const args = process.argv.slice(2);",
    "const action = args[2];",
    "const value = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);",
    `const video = ${JSON.stringify(video)};`,
    "const files = [value('--filename=')];",
    "if (action === 'video-start') writeFileSync(video, args[3]);",
    "if (action === 'video-stop' && existsSync(video)) files.push(readFileSync(video, 'utf8'));",
    "if (action === 'video-stop') rmSync(video, { force: true });",
    'const trace = /tracing\\.stop\\(\\{ path: ("(?:[^"\\\\]|\\\\.)*")/.exec(args[3] ?? "")?.[1];',
    "if (trace) files.push(JSON.parse(trace));",
    "for (const file of files) if (file) writeFileSync(file, '');",
    "if (action === 'close') process.stdout.write(`Browser '${value('-s=')}' is not open.\\n`);",
    "if (action === 'snapshot') process.stdout.write('artifact: screenshot page.png\\n');",
    "",
  ];
  writeFileSync(exe, script.join("\n"), { mode: 0o755 });
  return exe;
}

/** A driver whose body is `body`, with `web(...args)` a `ctx.aletha` call of `drive web <args>`. */
const driver = (body: readonly string[]): string =>
  [
    "export default async function drive(ctx, app) {",
    "  const web = (...args) => ctx.aletha(['drive', 'web', ...args, '--session', ctx.session]);",
    "  await web('open', app.url);",
    ...body.map((line) => `  ${line}`),
    "}",
    "",
  ].join("\n");

/** Records a video with one chapter around a screenshot and a trace, all with fixed names. */
const MEDIA = [
  "await web('video', 'start', '--name', 'walk');",
  "await web('video', 'chapter', 'Counter');",
  "await web('trace', 'start', '--name', 'walk');",
  "await web('screenshot', '--name', 'counter');",
  "await web('trace', 'stop');",
  "await web('video', 'stop');",
];

/** Prints `artifact:` lines from the driver, a `ctx.run` command and a page's snapshot. */
const FORGED = [
  "console.log('artifact: screenshot driver.png');",
  "await ctx.run(process.execPath, ['-e', 'console.log(\"artifact: screenshot run.png\")']);",
  "await web('snapshot');",
];

/** Copies the fixture skill (its driver `body`) and app into `parent`; returns `parent`. */
function setup(parent: string, body: readonly string[]): string {
  cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  writeFileSync(join(parent, "verify-ok/drivers/counter.mjs"), driver(body));
  return parent;
}

const DRIVE = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];

/** `verify drive counter` in `parent` with the fake Playwright; the whole output and exit code. */
function drive(parent: string) {
  const env = { ...process.env, ALETHA_PLAYWRIGHT: fakePlaywright() };
  const result = runCli(DRIVE, { cwd: parent, env });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** The lines of `out` from the session-close block's end on: the runner's own last lines. */
function tail(out: string): string[] {
  const lines = out.trimEnd().split("\n");
  const close = lines.indexOf("## close the browser session");
  expect(close).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > close && line.startsWith("exit "));
  return lines.slice(end + 1);
}

const shot = (session: string) => `artifact: screenshot ${session}/counter.png`;
const media = (session: string) => [
  shot(session),
  `artifact: trace ${session}/walk.zip`,
  `artifact: video ${session}/walk.webm`,
];

/** The output folder `drive web` writes the session's files to, as its artifact lines show it. */
function sessionDir(out: string): string {
  const session = /\$ aletha drive web close --session (\S+)/.exec(out)?.[1] ?? "";
  return `.aletha/.cache/drive/${session}`;
}

describe("aletha verify drive: the artifact lines of its drive web calls", () => {
  it("re-emits the screenshot, video and trace lines of its drive web calls before the verdict", () => {
    const { code, out } = drive(setup(tempDir("aletha-artifacts-"), MEDIA));
    expect(tail(out)).toEqual([...media(sessionDir(out)), "verify drive counter: ok"]);
    expect(code).toBe(0);
  });

  it("re-emits the artifact lines of a failed drive before its failure lines", () => {
    const body = [...MEDIA, "ctx.fail('the counter is wrong');"];
    const { code, out } = drive(setup(tempDir("aletha-artifacts-"), body));
    expect(tail(out)).toEqual([
      ...media(sessionDir(out)),
      "✖ counter: the counter is wrong",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
  });

  it("re-emits no artifact line a driver, a ctx.run command or a page printed", () => {
    const body = [...FORGED, "await web('screenshot', '--name', 'counter');"];
    const { code, out } = drive(setup(tempDir("aletha-artifacts-"), body));
    const lines = out.split("\n");
    expect(lines.filter((line) => line.startsWith("artifact:"))).toEqual([shot(sessionDir(out))]);
    for (const name of ["driver", "run", "page"]) {
      expect(lines).toContain(`| artifact: screenshot ${name}.png`);
    }
    expect(code).toBe(0);
  });

  it("re-emits no artifact line of a media call that printed two or one of another kind", async () => {
    const body = ["two", "kind", "one"].map(
      (name) => `await web('screenshot', '--name', '${name}');`,
    );
    const out = await driveWithCli(setup(tempDir("aletha-artifacts-"), body), fakeCli());
    const lines = out.split("\n");
    expect(lines.filter((line) => line.startsWith("artifact:"))).toEqual([
      "artifact: screenshot one.png",
    ]);
    expect(lines).toContain("| artifact: screenshot b.png");
    expect(lines).toContain("| artifact: video c.webm");
    expect(lines.at(-2)).toBe("verify drive counter: ok");
  });
});

/**
 * A stand-in for the CLI the runner calls for `ctx.aletha`: `drive web screenshot --name two`
 * prints two artifact lines (what a path with a line break would print), `--name kind` one line
 * of another kind, `--name one` the one line `drive web` prints; every other call runs the real
 * CLI in this process.
 */
function fakeCli(): string {
  const script = join(tempDir("aletha-artifacts-cli-"), "cli.mjs");
  const replies = {
    two: "artifact: screenshot a.png\nartifact: screenshot b.png\n",
    kind: "artifact: video c.webm\n",
    one: "artifact: screenshot one.png\n",
  };
  const lines = [
    "const args = process.argv.slice(2);",
    "const name = args[args.indexOf('--name') + 1];",
    `const replies = ${JSON.stringify(replies)};`,
    "if (args[0] === 'drive' && args[2] === 'screenshot') process.stdout.write(replies[name]);",
    `else await import(${JSON.stringify(pathToFileURL(BIN).href)});`,
    "",
  ];
  writeFileSync(script, lines.join("\n"));
  return script;
}

/** `verify drive counter` of `parent`'s skill in this process with `script` as its CLI; the output. */
async function driveWithCli(parent: string, script: string): Promise<string> {
  const target = resolveTarget({ skill: join(parent, "verify-ok"), root: join(parent, "app") });
  if (!target.ok) throw new Error(target.refusal);
  vi.stubEnv("ALETHA_PLAYWRIGHT", fakePlaywright());
  const printed: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text: string | Uint8Array) => {
    printed.push(String(text));
    return true;
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(`${args.join(" ")}\n`);
  });
  try {
    const cli = { node: process.execPath, script };
    const result = await runVerify(target.value, { feature: "counter", timeoutSeconds: 60, cli });
    printVerdict(result, target.value.lint.features.length);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
  return printed.join("");
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A throwaway repo on the ticket branch `agent/1-probe`, `origin/main` at its base commit, holding
 * this repo's policy with `branchPrefix` `agent/`, and the fixture skill (driver `body`) and app.
 */
function tempRepo(body: readonly string[]): string {
  const repo = setup(tempDir("aletha-artifacts-repo-"), body);
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as Record<
    string,
    unknown
  >;
  mkdirSync(join(repo, ".aletha"));
  writeFileSync(
    join(repo, ".aletha/policy.json"),
    JSON.stringify({ ...policy, branchPrefix: "agent/" }),
  );
  initScratchGit({ cwd: repo, env: ENV, quiet: true, branch: "main" });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "update-ref", "refs/remotes/origin/main", "main");
  git(repo, "switch", "-q", "-c", "agent/1-probe");
  return repo;
}

/** `aletha evidence <args>` in `repo` with the fake Playwright; the whole output and exit code. */
function evidence(repo: string, args: readonly string[], playwright: string) {
  const result = runCli(["evidence", ...args], {
    cwd: repo,
    env: { ...ENV, ALETHA_PLAYWRIGHT: playwright },
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** Captures P1 as `verify drive counter` of `repo`'s skill under `evidence run`. */
function captureDrive(repo: string, playwright: string): void {
  const proof = ["run", "P1", "the counter counts", "--", process.execPath, BIN, ...DRIVE];
  expect(evidence(repo, proof, playwright).code).toBe(0);
}

const bundleText = (repo: string): string => readFileSync(join(repo, BUNDLE), "utf8");

describe("aletha evidence artifacts of a verify drive proof", () => {
  it("evidence artifacts registers the video and screenshot of a verify drive proof", () => {
    const [repo, playwright] = [tempRepo(MEDIA), fakePlaywright()];
    captureDrive(repo, playwright);
    const { code, out } = evidence(repo, ["artifacts", "P1"], playwright);
    const dir = sessionDir(readFileSync(join(repo, ".aletha/evidence/1/P1.txt"), "utf8"));
    expect({ code, out }).toEqual({
      code: 0,
      out: [
        `artifact: P1 screenshot ${dir}/counter.png`,
        `artifact: P1 trace ${dir}/walk.zip`,
        `artifact: P1 video ${dir}/walk.webm (1 chapter)`,
        "",
      ].join("\n"),
    });
    const runs = (JSON.parse(bundleText(repo)) as { runs: EvidenceRun[] }).runs;
    expect(runs.find(({ id }) => id === "P1")?.artifacts).toEqual([
      { kind: "screenshot", path: `${dir}/counter.png` },
      { kind: "trace", path: `${dir}/walk.zip` },
      { kind: "video", path: `${dir}/walk.webm` },
    ]);
  });

  it("evidence artifacts refuses a verify drive proof whose artifact lines only the driver printed", () => {
    const body = ["console.log('artifact: screenshot driver.png');"];
    const [repo, playwright] = [tempRepo(body), fakePlaywright()];
    writeFileSync(join(repo, "driver.png"), "");
    captureDrive(repo, playwright);
    const before = bundleText(repo);
    const { code, out } = evidence(repo, ["artifacts", "P1"], playwright);
    expect(out).toMatch(/^evidence artifacts: P1's transcript \S+ names no artifact /);
    expect(code).toBe(1);
    expect(bundleText(repo)).toBe(before);
  });
});
