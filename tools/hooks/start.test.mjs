import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";
import { BUNDLE_TIMEOUT_MS, answer } from "./start.mjs";

describe("BUNDLE_TIMEOUT_MS", () => {
  it("lies below both harnesses' limits for the hook", () => {
    const read = (file) => readFileSync(join(ROOT, file), "utf8");
    const claude = JSON.parse(read(".claude/settings.json")).hooks.SessionStart[0].hooks[0];
    const omp = read(".omp/hooks/pre/aletha.ts").split("const recordStart")[1];
    const ompTimeout = Number(/timeout: ([\d_]+)/.exec(omp)[1].replaceAll("_", ""));
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(claude.timeout * 1000);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(ompTimeout);
  });
});

describe("answer", () => {
  it("prints nothing on stdout and passes the bundle's stderr on when it exited 0", () => {
    const result = { code: 0, stdout: "stray", stderr: "hook start: why; nothing recorded\n" };
    expect(answer(result)).toEqual({
      stdout: "",
      stderr: "hook start: why; nothing recorded\n",
    });
  });

  it("gives one stderr line with the last line of the bundle's output when it ran over", () => {
    expect(answer({ code: 124, stdout: "", stderr: "", out: "first\nlast\n" })).toEqual({
      stdout: "",
      stderr: `start: node ${BUNDLE} hook start --harness omp did not finish within 25 s: last\n`,
    });
  });

  it("ends the hook by a signal that ended the run", () => {
    const result = { code: 143, signal: "SIGTERM", stdout: "", stderr: "", out: "" };
    expect(answer(result)).toEqual({ signal: "SIGTERM" });
  });
});

// The launcher as the harness runs it, in a temp checkout whose bundle is a stand-in.
describe("the launcher in a checkout", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A checkout with the launcher and, unless `bundle` is null, that source as its bundle. */
  function checkout(bundle) {
    if (root) rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "aletha-start-"));
    const files = ["tools/hooks/start.mjs", "tools/lib/bundle.mjs", "tools/lib/sh.mjs"];
    const promote = [
      "tools/promote.mjs",
      "tools/promote-parse.mjs",
      "tools/promote-code.mjs",
      "tools/promote-lagging.mjs",
    ];
    for (const file of [...files, ...promote]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(root, file));
    }
    if (bundle !== null) {
      mkdirSync(join(root, dirname(BUNDLE)), { recursive: true });
      writeFileSync(join(root, BUNDLE), bundle);
    }
  }

  /** Runs the launcher as a harness does, from another directory: stdout, stderr and status. */
  function launch(args, stdin) {
    const result = spawnSync("node", [join(root, "tools/hooks/start.mjs"), ...args], {
      cwd: tmpdir(),
      input: stdin,
      encoding: "utf8",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  it("runs the bundle in its own checkout with the harness's stdin and prints nothing on stdout", () => {
    // The stand-in writes what it got into its checkout and talks on both streams.
    checkout(
      [
        'import fs from "node:fs";',
        "const input = fs.readFileSync(0, 'utf8');",
        "fs.writeFileSync('got.json', JSON.stringify([process.argv.slice(2), process.cwd(), input]));",
        "process.stdout.write('context\\n');",
        "process.stderr.write('hook start: noted\\n');",
      ].join("\n"),
    );
    const stdin = '{"session_id":"s-1","source":"startup"}';
    for (const harness of ["claude", "omp"]) {
      expect(launch(["--harness", harness], stdin)).toEqual({
        stdout: "",
        stderr: "hook start: noted\n",
        status: 0,
      });
      const [args, cwd, input] = JSON.parse(readFileSync(join(root, "got.json"), "utf8"));
      expect(args).toEqual(["hook", "start", "--harness", "omp"]);
      expect(realpathSync(cwd)).toBe(realpathSync(root));
      expect(input).toBe(stdin);
    }
  });

  it("reports a missing or failing bundle in one stderr line and exits 0", () => {
    checkout(null);
    const missing = launch(["--harness", "claude"], "{}");
    expect(missing).toEqual({ stdout: "", stderr: expect.any(String), status: 0 });
    expect(missing.stderr).toMatch(
      /^start: .*tools\/vendor\/aletha\.mjs not found; run `pnpm promote` in [^\n]*\n$/,
    );
    checkout("process.stdout.write('half\\n'); process.stderr.write('boom\\n'); process.exit(3);");
    expect(launch(["--harness", "omp"], "{}")).toEqual({
      stdout: "",
      stderr: `start: node ${BUNDLE} hook start --harness omp failed (exit 3): boom\n`,
      status: 0,
    });
  });

  it("exits 0 with the usage on stderr and runs no bundle on a usage error", () => {
    checkout("process.stdout.write('ran');");
    const usage = "start: usage: node tools/hooks/start.mjs --harness claude|omp\n";
    for (const args of [[], ["--harness", "cursor"], ["--harness", "claude", "--nope"]]) {
      expect(launch(args, "{}")).toEqual({ stdout: "", stderr: usage, status: 0 });
    }
  });
});
