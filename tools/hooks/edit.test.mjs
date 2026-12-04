import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";
import { BUNDLE_TIMEOUT_MS, answer } from "./edit.mjs";

/** The bundle's own budget for an edit run (`aletha hook edit --budget`, its default). */
const EDIT_BUDGET_MS = 20_000;

describe("BUNDLE_TIMEOUT_MS", () => {
  it("lies above the bundle's edit budget and below both harnesses' limits for the hook", () => {
    const read = (file) => readFileSync(join(ROOT, file), "utf8");
    const claude = JSON.parse(read(".claude/settings.json")).hooks.PostToolUse[0].hooks[0];
    const omp = read(".omp/hooks/pre/aletha.ts").split('pi.on("tool_result"')[1];
    const ompTimeout = Number(/timeout: ([\d_]+)/.exec(omp)[1].replaceAll("_", ""));
    expect(EDIT_BUDGET_MS).toBeLessThan(BUNDLE_TIMEOUT_MS);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(claude.timeout * 1000);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(ompTimeout);
  });
});

describe("answer", () => {
  it("passes the bundle's answer on when it exited 0", () => {
    const context = '{"additionalContext":"aletha: …"}\n';
    expect(answer("omp", { code: 0, stdout: context, stderr: "note\n" })).toEqual({
      stdout: context,
      stderr: "note\n",
    });
  });

  it("gives no context and one line on stderr when the bundle ran over", () => {
    expect(answer("claude", { code: 124, stdout: "partial", stderr: "" })).toEqual({
      stdout: "",
      stderr: `edit: node ${BUNDLE} hook edit --harness claude did not finish within 25 s\n`,
    });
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
    root = mkdtempSync(join(tmpdir(), "aletha-edit-"));
    const files = ["tools/hooks/edit.mjs", "tools/lib/bundle.mjs", "tools/lib/sh.mjs"];
    const promote = ["tools/promote.mjs", "tools/promote-parse.mjs", "tools/promote-code.mjs"];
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
    const result = spawnSync("node", [join(root, "tools/hooks/edit.mjs"), ...args], {
      cwd: tmpdir(),
      input: stdin,
      encoding: "utf8",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  it("runs the bundle in its own checkout with the harness's stdin and prints its answer", () => {
    checkout(
      [
        'import fs from "node:fs";',
        "const input = fs.readFileSync(0, 'utf8');",
        "const context = [process.argv.slice(2).join(' '), process.cwd(), input].join('|');",
        "process.stdout.write(JSON.stringify({ additionalContext: context }) + '\\n');",
      ].join("\n"),
    );
    const stdin = '{"toolName":"edit","input":{"path":"a.ts"},"isError":false}';
    for (const harness of ["claude", "omp"]) {
      const result = launch(["--harness", harness], stdin);
      expect(result.status).toBe(0);
      const context = JSON.parse(result.stdout).additionalContext.split("|");
      expect(context[0]).toBe(`hook edit --harness ${harness}`);
      expect(realpathSync(context[1])).toBe(realpathSync(root));
      expect(context[2]).toBe(stdin);
    }
  });

  it("gives no context, one line on stderr and exit 0 when the bundle is missing or fails", () => {
    checkout(null);
    const missing = launch(["--harness", "claude"], "{}");
    expect(missing).toEqual({ stdout: "", stderr: expect.any(String), status: 0 });
    expect(missing.stderr).toMatch(
      /^edit: .*tools\/vendor\/aletha\.mjs not found; run `pnpm promote` in .*\n$/,
    );
    checkout('process.stdout.write(\'{"additionalContext":"half"}\'); process.exit(3);');
    expect(launch(["--harness", "omp"], "{}")).toEqual({
      stdout: "",
      stderr: `edit: node ${BUNDLE} hook edit --harness omp failed (exit 3)\n`,
      status: 0,
    });
  });

  it("exits 0 with the usage on stderr and runs no bundle on a usage error", () => {
    checkout("process.stdout.write('ran');");
    const usage = "edit: usage: node tools/hooks/edit.mjs --harness claude|omp\n";
    for (const args of [[], ["--harness", "cursor"], ["--harness", "claude", "--nope"]]) {
      expect(launch(args, "{}")).toEqual({ stdout: "", stderr: usage, status: 0 });
    }
  });
});
