import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import {
  ANY_DEPTH_FOLDERS,
  ROOT_ONLY_FOLDERS,
  messageFindings,
  parseSarifResults,
} from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { rulesCommand } from "./index.ts";
import { AST_GREP_VERSION, RULES_DIR } from "./run.ts";
import { LANGUAGE_EXTENSIONS, SUPPRESSION_MESSAGE } from "./suppressions.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
const SUPPRESSION_ID = "ast-grep/suppression";

const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const BIN = join(ROOT, "packages/cli/src/bin.ts");
const FIXTURE = join(ROOT, "fixtures/rules/python");
const CONFIG = join(RULES_DIR, "sgconfig.yml");
const EMPTY_LOG =
  '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"ast-grep"}},"results":[]}]}';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

/** A fresh temp folder, removed after the test. */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-rules-run-"));
  temps.push(dir);
  return dir;
}

/**
 * A temp copy of the Python fixture that also holds its own `sgconfig.yml` with a rule reporting
 * every identifier, as a repository could: the scan must not use it.
 */
function repo(): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  mkdirSync(join(dir, "rules"));
  writeFileSync(join(dir, "sgconfig.yml"), "ruleDirs: [rules]\n");
  writeFileSync(
    join(dir, "rules/planted.yml"),
    "id: planted\nlanguage: python\nseverity: warning\nmessage: planted\nrule:\n  kind: identifier\n",
  );
  return dir;
}

/** An executable `/bin/sh` script `name` in `dir` with `body`; returns its path. */
function script(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** `aletha <args>` in `cwd`: exit code and both streams. */
function aletha(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = runCli(args, env === undefined ? { cwd } : { cwd, env });
  return { code: result.status, stdout: result.stdout, out: result.output };
}

/**
 * `aletha rules --out rules.sarif` in `root`, in a process of its own whose `process.execPath` a
 * preload points into `nodeFolder`, as if that folder held the running Node.
 */
function rulesWithNodeIn(nodeFolder: string, root: string, env: NodeJS.ProcessEnv) {
  const preload = join(tempDir(), "exec-path.mjs");
  writeFileSync(preload, `process.execPath = ${JSON.stringify(join(nodeFolder, "node"))};\n`);
  const args = ["--import", preload, BIN, "rules", "--out", "rules.sarif"];
  const run = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", env });
  return { code: run.status, out: run.stdout + run.stderr };
}

/** A folder holding an `npx` that records that it ran; `ran` says whether it did. */
function plantedNpx() {
  const dir = tempDir();
  script(dir, "npx", `touch '${join(dir, "ran")}'\necho '${EMPTY_LOG}'`);
  return { dir, ran: () => existsSync(join(dir, "ran")) };
}

describe("aletha rules", () => {
  it("writes the SARIF log of the rules, paths relative to the root", () => {
    const root = repo();
    const cwd = tempDir();
    const run = aletha(cwd, [
      "rules",
      "--out",
      "logs/rules.sarif",
      "--root",
      root,
      "--ast-grep",
      AST_GREP,
    ]);
    expect(run.out).toMatch(/^rules: [1-9]\d* finding\(s\) in 4 file\(s\): logs\/rules\.sarif\n$/);
    expect(run.code).toBe(0);
    const results = parseSarifResults(
      JSON.parse(readFileSync(join(cwd, "logs/rules.sarif"), "utf8")),
    );
    const findings = results.reduce((sum, file) => sum + file.messages.length, 0);
    expect(run.stdout).toContain(`rules: ${String(findings)} finding(s)`);
    expect(results.map(({ filePath }) => filePath).sort()).toEqual([
      "comments.py",
      "test_retried.py",
      "test_skipped.py",
      "timers.py",
    ]);
    const ids = new Set(results.flatMap(({ messages }) => messages.map(({ ruleId }) => ruleId)));
    expect([...ids].sort()).toEqual([
      "ast-grep/python/no-comments",
      "ast-grep/python/no-flake-workarounds/retried",
      "ast-grep/python/no-flake-workarounds/skipped",
      "ast-grep/python/no-imperative-timers",
    ]);
  });

  it("writes the SARIF log of the rules over files an ignore file or a hidden folder holds, without environments and build output", () => {
    const root = repo();
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    initScratchGit({ cwd: root, env, quiet: true });
    expect(existsSync(join(root, ".git/HEAD"))).toBe(true);
    writeFileSync(join(root, ".gitignore"), "timers.py\n");
    writeFileSync(join(root, ".ignore"), "comments.py\n");
    writeFileSync(join(root, ".git/info/exclude"), "test_skipped.py\n");
    const timer = "import time\ntime.sleep(1)\n";
    for (const path of [
      ".hidden/t.py",
      "src/build/t.py",
      "build/t.py",
      "pkg/node_modules/t.py",
      ".venv/t.py",
    ]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), timer);
    }
    const run = aletha(root, ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP]);
    expect(run.code).toBe(0);
    const results = parseSarifResults(JSON.parse(readFileSync(join(root, "rules.sarif"), "utf8")));
    expect(results.map(({ filePath }) => filePath).sort()).toEqual([
      ".hidden/t.py",
      "comments.py",
      "src/build/t.py",
      "test_retried.py",
      "test_skipped.py",
      "timers.py",
    ]);
  });

  it("writes the SARIF log of the rules with every ast-grep-ignore comment as a finding, so a suppressed timer still raises a count", () => {
    const root = tempDir();
    writeFileSync(join(root, "a.py"), "import time\n");
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules/b.py"), "x = 1  # ast-grep-ignore\n");
    writeFileSync(join(root, "notes.txt"), "ast-grep-ignore\n");
    const rules = ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP];
    expect(aletha(root, rules).out).toBe("rules: 0 finding(s) in 0 file(s): rules.sarif\n");
    expect(aletha(root, ["ratchet", "update", "--init", "--sarif", "rules.sarif"]).code).toBe(0);
    writeFileSync(join(root, "a.py"), "import time\ntime.sleep(1)  # ast-grep-ignore\n");
    expect(aletha(root, rules).out).toBe("rules: 1 finding(s) in 1 file(s): rules.sarif\n");
    const results = parseSarifResults(JSON.parse(readFileSync(join(root, "rules.sarif"), "utf8")));
    expect(results).toEqual([
      {
        filePath: "a.py",
        messages: [{ ruleId: SUPPRESSION_ID, message: SUPPRESSION_MESSAGE, line: 2, column: 18 }],
      },
    ]);
    expect(messageFindings(SUPPRESSION_ID, { "a.py:2": SUPPRESSION_MESSAGE })).toEqual([]);
    const check = aletha(root, ["ratchet", "check", "--sarif", "rules.sarif"]);
    expect(check.out).toContain(`a.py: ${SUPPRESSION_ID} 1 > 0 allowed`);
    expect(check.code).toBe(1);
  });

  it("writes nothing when ast-grep fails: a non-zero exit gives its code and stderr", () => {
    const cwd = tempDir();
    const failing = script(
      cwd,
      "ast-grep",
      "echo partial\necho 'cannot parse sgconfig' >&2\nexit 2",
    );
    const run = aletha(cwd, ["rules", "--out", "rules.sarif", "--ast-grep", failing]);
    expect(run.out).toBe("rules: ast-grep exited 2\ncannot parse sgconfig\n");
    expect(run.code).toBe(1);
    expect(existsSync(join(cwd, "rules.sarif"))).toBe(false);
  });

  it("writes nothing when ast-grep fails to write a log the ratchet reads", () => {
    const cwd = tempDir();
    const unfinished =
      '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"ast-grep"}},"invocations":[{"executionSuccessful":false}],"results":[]}]}';
    const cases = [
      { body: "echo 'not json'", reason: /^  stdout is no JSON: Unexpected token .*\n$/ },
      {
        body: `echo '${unfinished}'`,
        reason:
          /^  runs\.0\.invocations\.0\.executionSuccessful: false: the tool did not finish.*\n$/,
      },
    ];
    for (const { body, reason } of cases) {
      const tool = script(cwd, "ast-grep", body);
      const run = aletha(cwd, ["rules", "--out", "out/rules.sarif", "--ast-grep", tool]);
      const [header, ...lines] = run.out.split(/(?<=\n)/);
      expect(header).toBe("rules: ast-grep wrote no SARIF the ratchet reads:\n");
      expect(lines.join("")).toMatch(reason);
      expect(run.code).toBe(1);
      expect(existsSync(join(cwd, "out"))).toBe(false);
    }
  });

  it("writes nothing when ast-grep fails to start: --ast-grep is a path from the working directory, not the root", () => {
    const root = repo();
    script(root, "ast-grep", `echo '${EMPTY_LOG}'`);
    const cwd = realpathSync(tempDir());
    const run = aletha(cwd, [
      "rules",
      "--out",
      "rules.sarif",
      "--root",
      root,
      "--ast-grep",
      "ast-grep",
    ]);
    const tool = join(cwd, "ast-grep");
    expect(run.out).toBe(`rules: cannot run ${tool}: spawnSync ${tool} ENOENT\n`);
    expect(run.code).toBe(1);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("refuses a build without rules and writes nothing", async () => {
    const cwd = tempDir();
    const missing = join(cwd, "ast-grep");
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const out = join(cwd, "rules.sarif");
    await rulesCommand(missing).parseAsync(["--out", out, "--ast-grep", AST_GREP], {
      from: "user",
    });
    expect(errors).toEqual([
      `rules: no rules at ${missing}: this build of aletha does not carry them; run aletha from its sources or its npm package`,
    ]);
    expect(process.exitCode).toBe(1);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("refuses a --root that is no folder", () => {
    const cwd = tempDir();
    const run = aletha(cwd, [
      "rules",
      "--out",
      "rules.sarif",
      "--root",
      "absent",
      "--ast-grep",
      AST_GREP,
    ]);
    expect(run.out).toBe("rules: --root absent: no such folder\n");
    expect(run.code).toBe(1);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("pins the workspace's ast-grep and runs it through the npx next to the running Node in the root, without npm_config_ variables", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      devDependencies: Record<string, string>;
    };
    expect(AST_GREP_VERSION).toBe(manifest.devDependencies["@ast-grep/cli"]);
    const root = repo();
    const node = tempDir();
    const record = (name: string) => `'${join(node, name)}'`;
    script(
      node,
      "npx",
      [
        `printf '%s\\n' "$PWD" > ${record("cwd")}`,
        `printf '%s\\n' "$PATH" > ${record("path")}`,
        `env | grep -i '^npm_config_' > ${record("env")}`,
        `printf '%s\\n' "$@" > ${record("args")}`,
        `echo '${EMPTY_LOG}'`,
      ].join("\n"),
    );
    const planted = plantedNpx();
    const env = {
      ...process.env,
      PATH: `${planted.dir}${delimiter}${process.env.PATH ?? ""}`,
      npm_config_registry: "http://127.0.0.1:9/",
      NPM_CONFIG_USERCONFIG: join(root, ".npmrc"),
    };
    const run = rulesWithNodeIn(node, root, env);
    expect(run.out).toBe("rules: 0 finding(s) in 0 file(s): rules.sarif\n");
    expect(run.code).toBe(0);
    expect(planted.ran()).toBe(false);
    const recorded = (name: string) => readFileSync(join(node, name), "utf8");
    expect(realpathSync(recorded("cwd").trimEnd())).toBe(realpathSync(root));
    expect(recorded("path").trimEnd()).toBe(`${node}${delimiter}${env.PATH}`);
    expect(recorded("env")).toBe("");
    const globs = [
      ...ANY_DEPTH_FOLDERS.map((folder) => `!${folder}`),
      ...ROOT_ONLY_FOLDERS.map((folder) => `!/${folder}`),
    ];
    expect(globs).toEqual(
      expect.arrayContaining(["!node_modules", "!.venv", "!/build", "!/.aletha"]),
    );
    expect(recorded("args").trimEnd().split("\n")).toEqual([
      "--yes",
      "--prefix",
      RULES_DIR,
      "--package=@ast-grep/cli@0.51.3",
      "ast-grep",
      "scan",
      "-c",
      CONFIG,
      "--format",
      "sarif",
      ...["vcs", "dot", "exclude", "global", "parent", "hidden"].flatMap((kind) => [
        "--no-ignore",
        kind,
      ]),
      ...globs.flatMap((glob) => ["--globs", glob]),
      ".",
    ]);
  });

  it("refuses with a fix when no npx is next to the running Node, and never runs the one on PATH", () => {
    const root = repo();
    const node = tempDir();
    const planted = plantedNpx();
    const env = { ...process.env, PATH: `${planted.dir}${delimiter}${process.env.PATH ?? ""}` };
    const run = rulesWithNodeIn(node, root, env);
    const npx = join(node, "npx");
    expect(run.out).toBe(
      `rules: cannot run ${npx}: spawnSync ${npx} ENOENT. Fix: install npm next to the Node in ${node}, or pass --ast-grep <path> to an ast-grep executable\n`,
    );
    expect(run.code).toBe(1);
    expect(planted.ran()).toBe(false);
    expect(existsSync(join(root, "rules.sarif"))).toBe(false);
  });

  it("gives the child a PATH of the running Node's folder alone when its own PATH is empty", () => {
    const root = repo();
    const node = tempDir();
    script(node, "npx", `printf '%s\\n' "$PATH" > '${join(node, "path")}'\necho '${EMPTY_LOG}'`);
    const run = rulesWithNodeIn(node, root, { ...process.env, PATH: "" });
    expect(run.out).toBe("rules: 0 finding(s) in 0 file(s): rules.sarif\n");
    expect(readFileSync(join(node, "path"), "utf8")).toBe(`${node}\n`);
  });

  it("knows the file extensions of every language it has rules for", () => {
    const languages = readdirSync(join(RULES_DIR, "rules"));
    expect(languages.filter((language) => LANGUAGE_EXTENSIONS[language] === undefined)).toEqual([]);
  });
});
