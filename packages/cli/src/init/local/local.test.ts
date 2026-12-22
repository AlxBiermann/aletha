import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseGateConfig, parsePolicy } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { runGate } from "../../gate/index.ts";
import { initScratchGit, runCli } from "../../testing/index.ts";
import { runInitLocal } from "./run.ts";
import type { LocalInitOptions } from "./run.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
const BIN = resolve(import.meta.dirname, "../../bin.ts");
const REFERENCE = join(REPO_ROOT, "fixtures/reference/vite-react");
/** What an install or a build leaves in a reference fixture; `init --local` needs none of it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
const CREATED = [
  ".agents/skills/correct",
  ".agents/skills/create-verification-skill",
  ".agents/skills/groom-task",
  ".agents/skills/work-task",
  ".agents/skills/review-task",
  ".aletha/policy.json",
  ".aletha/gate.json",
  "eslint.config.ratchet.mjs",
  ".aletha/corrections.jsonl",
];

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-local-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** Every test here runs git, some the CLI and the gate, as child processes. */
const SPAWNS = { timeout: 60_000 };

/** Besides Aletha's own: the variables that move a harness's user-level folder out of the temp home. */
const DROPPED = [
  "ALETHA_HOME",
  "ALETHA_GATE_JUDGE",
  "ALETHA_GATE_ROOT",
  "ALETHA_EVIDENCE_RUN",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "PI_CODING_AGENT_DIR",
];
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !DROPPED.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

interface Repo {
  readonly tree: string;
  readonly home: string;
  /** The local folder the rule names: `<home>/app-<8 hex of the common dir>`. */
  readonly folder: string;
  readonly env: NodeJS.ProcessEnv;
  /** The user's home folder: empty, so no harness is wired by default. */
  readonly user: string;
}

/**
 * A git work tree `app`: the vite-react fixture without its install or a Go-only root.
 * One commit on `main`, no remote; `ALETHA_HOME` a folder that does not exist yet, and an
 * empty user home folder.
 */
function repo(name: string, stack: "vite-react" | "go" = "vite-react"): Repo {
  const tree = join(SCRATCH, name, "app");
  if (stack === "go") {
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, "go.mod"), "module example.com/app\n\ngo 1.26.0\n");
    writeFileSync(join(tree, "main.go"), "package main\nfunc main() {}\n");
  } else {
    cpSync(REFERENCE, tree, {
      recursive: true,
      filter: (source) => !UNTRACKED.includes(basename(source)),
    });
  }
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  const home = join(SCRATCH, name, "home");
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const user = join(SCRATCH, name, "user");
  mkdirSync(user);
  const env = { ...ENV, ALETHA_HOME: home };
  return { tree, home, folder: join(home, `app-${hash}`), env, user };
}

/** Every path of the work tree with its text, `.git/config` included, other `.git` entries not. */
function snapshot(tree: string): string {
  const paths = (readdirSync(tree, { recursive: true }) as string[])
    .filter((path) => path !== ".git" && !path.startsWith(`.git/`))
    .sort();
  return JSON.stringify([
    ...paths.map((path) => [path, readdirOrText(join(tree, path))]),
    [".git/config", readFileSync(join(tree, ".git/config"), "utf8")],
  ]);
}

function readdirOrText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Every file below `folder` with its text: what a second run must not change. */
function contents(folder: string): string {
  const paths = (readdirSync(folder, { recursive: true }) as string[]).sort();
  return JSON.stringify(paths.map((path) => [path, readdirOrText(join(folder, path))]));
}

function init({ tree, env, user }: Repo, options: LocalInitOptions = {}) {
  return runInitLocal({ root: tree, cli: "aletha", ...options }, { env, home: user });
}

describe("aletha init --local on a reference fixture", SPAWNS, () => {
  it("keeps Vue primary but applies Solid too, without React for Vite alone", () => {
    const at = repo("mixed");
    const dependencies = { vue: "3", "solid-js": "1", vite: "8" };
    writeFileSync(join(at.tree, "package.json"), JSON.stringify({ dependencies }));
    const before = snapshot(at.tree);
    const result = init(at);
    expect(result.code).toBe(0);
    expect(result.out[0]).toBe("stack: vue, solid (dependency vue, dependency solid-js)");
    const config = readFileSync(join(at.folder, "eslint.config.ratchet.mjs"), "utf8");
    expect(config.match(/aletha\.configs\.\w+\.rules/g)).toEqual([
      "aletha.configs.node.rules",
      "aletha.configs.solid.rules",
      "aletha.configs.vue.rules",
      "aletha.configs.test.rules",
    ]);
    expect(snapshot(at.tree)).toBe(before);
  });

  it("sets the local folder up and changes nothing in the repository", async () => {
    const at = repo("fresh");
    const before = snapshot(at.tree);
    const first = init(at);
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.out.slice(0, 1)).toEqual(["stack: vite-react (dependencies vite and react)"]);
    const report = first.out.slice(6, first.out.indexOf("next:"));
    expect(report).toEqual([
      `local folder: ${at.folder}`,
      ...CREATED.map((path) => `created: ${path}`),
      "init: 9 created, 0 updated, 0 kept",
    ]);
    expect(snapshot(at.tree)).toBe(before);
    expect(git(at.tree, "status", "--porcelain")).toBe("");

    const policy = parsePolicy(
      JSON.parse(readFileSync(join(at.folder, ".aletha/policy.json"), "utf8")),
    );
    expect(policy).toMatchObject({ tracker: { adapter: "local" }, base: "refs/heads/main" });
    expect(policy.board).toBeUndefined();
    const gate = parseGateConfig(
      JSON.parse(readFileSync(join(at.folder, ".aletha/gate.json"), "utf8")),
    );
    expect(gate.checks.map(({ id }) => id)).toEqual([
      "ratchet",
      "skills",
      "corrections",
      "feature-map",
      "evidence",
      "review",
    ]);
    expect(readFileSync(join(at.folder, ".aletha/corrections.jsonl"), "utf8")).toBe("");
    expect(existsSync(join(at.folder, ".agents/skills/create-verification-skill/SKILL.md"))).toBe(
      true,
    );

    const check = runCli(["policy", "check", join(at.folder, ".aletha/policy.json")], {
      cwd: at.tree,
      env: at.env,
    });
    expect(check.status).toBe(0);
    const run = await runGate(undefined, {
      cwd: at.tree,
      env: at.env,
      cliEntry: BIN,
      only: ["skills", "corrections"],
    });
    expect(run.red).toEqual([]);
    expect(run.green).toBe(true);
    expect(git(at.tree, "status", "--porcelain")).toBe("");

    const written = contents(at.folder);
    const second = init(at);
    expect(second.code).toBe(0);
    expect(second.out).toContain("init: 0 created, 0 updated, 9 kept");
    expect(second.out.filter((line) => line.startsWith("kept: "))).toEqual(
      CREATED.map((path) => `kept: ${path}`),
    );
    expect(contents(at.folder)).toBe(written);
    expect(snapshot(at.tree)).toBe(before);
  });

  it("task skills install locally, pass lint and keep edits on the second run", () => {
    const at = repo("task-skills");
    const before = snapshot(at.tree);
    expect(init(at).code).toBe(0);
    const skills = join(at.folder, ".agents/skills");
    for (const name of ["groom-task", "work-task", "review-task"]) {
      expect(readFileSync(join(skills, name, "SKILL.md"), "utf8")).toContain(`name: ${name}\n`);
    }
    const lint = runCli(["skills", "lint"], { cwd: at.tree, env: at.env });
    expect([lint.status, lint.output]).toEqual([0, "skills ok: 5 skill(s)\n"]);
    const checklist = join(skills, "review-task/references/checklist.md");
    expect(readFileSync(checklist, "utf8")).toContain("## Trust boundary");
    writeFileSync(checklist, "my checklist\n");

    writeFileSync(join(skills, "work-task/references/feature.md"), "my playbook\n");
    const edited = contents(at.folder);
    const again = init(at);
    expect(again.code).toBe(0);
    expect(again.out).toContain("kept: .agents/skills/work-task");
    expect(again.out).toContain("kept: .agents/skills/review-task");
    expect(contents(at.folder)).toBe(edited);
    expect(snapshot(at.tree)).toBe(before);
  });

  it("task skills refuse a file or link before writing any planned path", () => {
    const at = repo("task-collision");
    const skills = join(at.folder, ".agents/skills");
    mkdirSync(skills, { recursive: true });
    writeFileSync(join(skills, "groom-task"), "mine\n");
    symlinkSync(at.user, join(skills, "work-task"));
    const result = init(at, { harness: "claude" });
    expect(result.code).toBe(1);
    const problems = result.err.join("\n");
    expect(problems).toContain("groom-task: is a file");
    expect(problems).toContain("work-task: is a symlink");
    expect(result.err.at(-1)).toBe("init: nothing was written");
    expect(readFileSync(join(skills, "groom-task"), "utf8")).toBe("mine\n");
    expect(readdirSync(skills).sort()).toEqual(["groom-task", "work-task"]);
    expect(readdirSync(at.user)).toEqual([]);
    expect(existsSync(join(at.folder, ".aletha"))).toBe(false);
  });

  it("prints the user-level hook commands, the verify skill in the local folder and the gate", () => {
    const at = repo("steps");
    const { out } = init(at, { cli: "node /opt/aletha.ts" });
    const next = out.slice(out.indexOf("next:") + 1);
    expect(next).toContain("   claude: node /opt/aletha.ts hook stop --harness claude --local");
    expect(next).toContain("   claude: node /opt/aletha.ts hook edit --harness claude --local");
    expect(next).toContain(
      '   cursor: cd "$CURSOR_PROJECT_DIR" && node /opt/aletha.ts hook stop --harness cursor --local',
    );
    expect(next).toContain(
      '   cursor: cd "$CURSOR_PROJECT_DIR" && node /opt/aletha.ts hook edit --harness cursor --local',
    );
    expect(next).toContain(
      `   node /opt/aletha.ts verify lint ${at.folder}/.agents/skills/verify-<app> --require-verified`,
    );
    expect(next.at(-1)).toBe("   node /opt/aletha.ts gate run");
  });
});

describe("aletha init --local: ratchet", SPAWNS, () => {
  const cli = `node ${JSON.stringify(BIN)}`;
  const gate = ({ tree, env }: Repo, ...args: string[]) =>
    runCli(["gate", "run", "--only", "ratchet", ...args], { cwd: tree, env });

  function commit(at: Repo, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(at.tree, file), text);
    git(at.tree, "add", ...Object.keys(files));
    git(at.tree, "commit", "-qm", "change the fixture");
  }

  function linkInstall(folder: string): void {
    const modules = join(folder, "node_modules");
    mkdirSync(join(modules, ".bin"), { recursive: true });
    for (const name of ["eslint", "typescript-eslint"]) {
      symlinkSync(join(REPO_ROOT, "node_modules", name), join(modules, name));
    }
    symlinkSync("../eslint/bin/eslint.js", join(modules, ".bin/eslint"));
    symlinkSync(join(REPO_ROOT, "packages/eslint-plugin"), join(modules, "eslint-plugin-aletha"));
  }

  it.each(["go-only", "go-with-prettier"])(
    "does not require an ESLint ratchet without lintable sources: %s",
    (stack) => {
      const at = repo(stack, "go");
      if (stack === "go-with-prettier") {
        mkdirSync(join(at.tree, "web/dist"), { recursive: true });
        commit(at, {
          "package.json": JSON.stringify({
            scripts: { test: "go test ./..." },
            devDependencies: { prettier: "^3" },
          }),
          "web/dist/compiled.js": "// generated\n",
        });
      }
      const result = init(at, { cli });
      expect(result.code, result.err.join("\n")).toBe(0);
      expect(result.out.join("\n")).not.toMatch(/npm install --prefix|ratchet update --init/);
      const config = parseGateConfig(
        JSON.parse(readFileSync(join(at.folder, ".aletha/gate.json"), "utf8")),
      );
      expect(config.checks.map(({ id }) => id)).not.toContain("ratchet");
      if (stack === "go-with-prettier") expect(config.checks.map(({ id }) => id)).toContain("test");
      expect(existsSync(join(at.folder, "eslint.config.ratchet.mjs"))).toBe(false);
      expect(git(at.tree, "status", "--porcelain")).toBe("");
    },
  );

  it("includes Angular HTML as the only local source and judges its edits", () => {
    const at = repo("angular-html", "go");
    const dependencies = { "@angular/core": "22" };
    commit(at, {
      "package.json": JSON.stringify({ dependencies }),
      "app.html": "<p>Hello</p>\n",
    });
    const { out } = init(at, { cli });
    const next = out.slice(out.indexOf("next:") + 1);
    const packages =
      "typescript-eslint @angular-eslint/template-parser @angular-eslint/eslint-plugin-template";
    expect(next[1]).toBe(
      `   npm install --prefix "${at.folder}" eslint eslint-plugin-aletha ${packages}`,
    );
    expect(gate(at).output).toContain(packages);
    linkInstall(at.folder);
    symlinkSync(
      join(REPO_ROOT, "packages/cli/node_modules/@angular-eslint"),
      join(at.folder, "node_modules/@angular-eslint"),
    );
    const run = spawnSync("/bin/sh", ["-c", next[2] ?? ""], {
      cwd: at.tree,
      env: at.env,
      encoding: "utf8",
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(gate(at).status).toBe(0);
    commit(at, { "app.html": "<!-- new -->\n<p>Hello</p>\n" });
    const red = gate(at, "--edited", "app.html");
    expect(red.status).toBe(1);
    expect(red.output).toContain("app.html: aletha/no-comments 1 > 0 allowed");
  });

  it("judges a Nuxt project's only source, a .vue file, on full and edited runs", () => {
    const at = repo("nuxt", "go");
    const file = "App.vue";
    commit(at, {
      "package.json": JSON.stringify({ dependencies: { nuxt: "4" } }),
      [file]: "<script setup>const price = ref(0);</script>\n",
    });
    const before = snapshot(at.tree);
    const { out } = init(at, { cli });
    const next = out.slice(out.indexOf("next:") + 1);
    const packages = "eslint eslint-plugin-aletha vue-eslint-parser";
    expect(next[1]).toBe(`   npm install --prefix "${at.folder}" ${packages}`);
    expect(gate(at).output).toContain(packages);
    linkInstall(at.folder);
    symlinkSync(
      join(REPO_ROOT, "packages/cli/node_modules/vue-eslint-parser"),
      join(at.folder, "node_modules/vue-eslint-parser"),
    );
    const run = spawnSync("/bin/sh", ["-c", next[2] ?? ""], {
      cwd: at.tree,
      env: at.env,
      encoding: "utf8",
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(gate(at).status).toBe(0);
    expect(snapshot(at.tree)).toBe(before);
    commit(at, {
      [file]: "<script setup>watch(price, v => { total.value = v * 2; });</script>\n",
    });
    const finding = `${file}: aletha/no-derived-watch 1 > 0 allowed`;
    for (const result of [gate(at), gate(at, "--edited", file)]) {
      expect(result.status).toBe(1);
      expect(result.output).toContain(finding);
    }
  });

  it("ratchet without eslint is red with the local install and baseline commands", () => {
    const at = repo("missing-linter");
    const before = snapshot(at.tree);
    const { out } = init(at, { cli });
    const first = out.slice(out.indexOf("next:") + 1);
    expect(first[0]).toMatch(/^1\. .*local baseline/);
    expect(first[1]).toBe(`   npm install --prefix "${at.folder}" eslint eslint-plugin-aletha`);
    expect(existsSync(join(at.folder, "node_modules"))).toBe(false);
    const red = gate(at);
    expect(red.status).toBe(1);
    expect(red.output).toContain("gate: RED (ratchet)");
    expect(red.output).toMatch(/fix: .*npm install --prefix .*eslint eslint-plugin-aletha/);
    expect(red.output).toContain(`${cli} ratchet update --init --eslint-json`);
    expect(gate(at, "--edited", "src/App.jsx").status).toBe(1);
    expect(gate(at, "--edited", "package.json").status).toBe(0);
    expect(snapshot(at.tree)).toBe(before);
    expect(git(at.tree, "status", "--porcelain")).toBe("");
  });

  it("creates and lowers the local baseline and rejects suppressed effects on full and edit runs", () => {
    const at = repo("local $HOME and 'quotes'");
    const effect = 'import {useEffect} from "react";\nuseEffect(() => {}, []);\n';
    const suppress = (path: string) =>
      JSON.stringify({ [path]: { "aletha/no-use-effect": { count: 1 } } });
    commit(at, {
      "tsconfig.json": "{}\n",
      "src/old.tsx": effect,
      "eslint-suppressions.json": suppress("src/old.tsx"),
    });
    const before = snapshot(at.tree);
    const { out } = init(at, { cli });
    const next = out.slice(out.indexOf("next:") + 1);
    expect(next[1]).toMatch(/eslint eslint-plugin-aletha typescript-eslint$/);
    const command = next[2] ?? "";
    expect(command).toContain(`${cli} ratchet update --init`);
    linkInstall(at.folder);
    const baseline = join(at.folder, ".aletha/baseline.json");
    expect(gate(at).output).toContain(`no baseline at ${baseline}`);
    const run = (line: string) =>
      spawnSync("/bin/sh", ["-c", line], { cwd: at.tree, env: at.env, encoding: "utf8" });
    const created = run(command);
    expect(created.status, created.stdout + created.stderr).toBe(0);
    expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
      counts: { "src/old.tsx": { "aletha/no-use-effect": 1 } },
    });
    expect(gate(at).status).toBe(0);
    expect(snapshot(at.tree)).toBe(before);
    expect(git(at.tree, "status", "--porcelain")).toBe("");

    const file = "src/new effect.tsx";
    commit(at, {
      [file]: effect,
      "src/other.js": "// another violation\n",
      "eslint-suppressions.json": suppress(file),
    });
    const changed = snapshot(at.tree);
    const red = gate(at);
    expect(red.status).toBe(1);
    expect(red.output).toContain(`${file}: aletha/no-use-effect 1 > 0 allowed`);
    expect(red.output).toContain("Fix: compute the value during render");
    expect(red.output).toContain("src/other.js: aletha/no-comments");
    const edit = gate(at, "--edited", file, "package.json");
    expect(edit.status).toBe(1);
    expect(edit.output).toContain(`${file}:2:1`);
    expect(edit.output).not.toContain("src/other.js");
    expect(gate(at, "--edited", "src/old.tsx").status).toBe(0);
    expect(snapshot(at.tree)).toBe(changed);
    expect(git(at.tree, "status", "--porcelain")).toBe("");

    const clean = "export const value: number = 1;\n";
    commit(at, { [file]: clean, "src/old.tsx": clean, "src/other.js": "" });
    const lowered = run(command.replace("update --init", "update"));
    expect(lowered.status, lowered.stdout + lowered.stderr).toBe(0);
    expect(lowered.stdout).toContain("lowered: src/old.tsx: aletha/no-use-effect 1 → 0");
    const cache = readdirSync(join(at.folder, ".aletha/.cache"));
    expect(cache.filter((name) => name.startsWith("ratchet-eslint"))).toEqual([]);
    const config = join(at.folder, "eslint.config.ratchet.mjs");
    const custom = `${readFileSync(config, "utf8")}\n// custom\n`;
    writeFileSync(config, custom);
    const again = init(at, { cli });
    expect(again.out).toContain("kept: eslint.config.ratchet.mjs");
    expect(readFileSync(config, "utf8")).toBe(custom);
    expect(again.out.join("\n")).not.toMatch(/npm install --prefix|ratchet update --init/);
    expect(git(at.tree, "status", "--porcelain")).toBe("");
  });
});

describe("aletha init --local refuses, and nothing is written", SPAWNS, () => {
  /** Runs `init --local` and asserts the refusal `pattern` and that no home folder appeared. */
  function refused(at: Repo, options: LocalInitOptions, pattern: RegExp): void {
    const before = snapshot(at.tree);
    const result = init(at, options);
    expect(result.code).toBe(1);
    expect(result.err.at(-1)).toBe("init: nothing was written");
    expect(result.err.join("\n")).toMatch(pattern);
    expect(existsSync(at.home)).toBe(false);
    expect(snapshot(at.tree)).toBe(before);
  }

  it("a work tree that holds .aletha/policy.json", () => {
    const at = repo("tracked");
    mkdirSync(join(at.tree, ".aletha"));
    writeFileSync(join(at.tree, ".aletha/policy.json"), "{}\n");
    git(at.tree, "add", "-A");
    git(at.tree, "commit", "-q", "-m", "tracked");
    refused(at, {}, /^init: this repository keeps its Aletha files in its work tree/m);
  });

  it("--repo", () => {
    refused(repo("options"), { repo: "acme/app" }, /^init: --repo: /m);
  });

  it("a --harness name that is no harness", () => {
    refused(repo("harness"), { harness: "claude,vim" }, /^init: --harness: "vim" is no harness/m);
  });

  it("a --cli of two lines", () => {
    refused(repo("cli"), { cli: "a\nb" }, /^init: --cli: /m);
  });

  it("a relative ALETHA_HOME", () => {
    const at = repo("relative");
    const result = runInitLocal({ root: at.tree }, { env: { ...ENV, ALETHA_HOME: "rel/home" } });
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      'init: ALETHA_HOME must be an absolute path, got "rel/home"',
      "init: nothing was written",
    ]);
  });

  it("an ALETHA_HOME inside the work tree", () => {
    const at = repo("inside");
    const home = join(at.tree, ".home");
    const result = runInitLocal({ root: at.tree }, { env: { ...ENV, ALETHA_HOME: home } });
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(/^init: the local folder .* lies inside the work tree/);
    expect(existsSync(home)).toBe(false);
    expect(git(at.tree, "status", "--porcelain")).toBe("");
  });

  // Only a case-insensitive file system (macOS, Windows) names the work tree in another case.
  const probe = join(SCRATCH, "case-probe");
  mkdirSync(probe);
  it.runIf(existsSync(join(SCRATCH, "CASE-PROBE")))(
    "an ALETHA_HOME inside the work tree, written in another letter case",
    () => {
      const at = repo("cased");
      const home = join(SCRATCH, "CASED", "APP", ".home");
      const result = runInitLocal({ root: at.tree }, { env: { ...ENV, ALETHA_HOME: home } });
      expect(result.code).toBe(1);
      expect(result.err[0]).toMatch(/^init: the local folder .* lies inside the work tree/);
      expect(git(at.tree, "status", "--porcelain")).toBe("");
    },
  );

  it("a --root outside any git work tree", () => {
    const outside = join(SCRATCH, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "package.json"), "{}\n");
    const home = join(SCRATCH, "outside-home");
    const result = runInitLocal({ root: outside }, { env: { ...ENV, ALETHA_HOME: home } });
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      `init: not in a git work tree: ${outside}`,
      "init: nothing was written",
    ]);
    expect(existsSync(home)).toBe(false);
  });

  it("--base without --local", () => {
    const at = repo("base-alone");
    const result = runCli(["init", "--base", "refs/heads/main"], { cwd: at.tree, env: at.env });
    expect(result.status).toBe(1);
    expect(result.output).toBe(
      "init: --base: only with --local, which writes a policy with a base\n",
    );
    expect(git(at.tree, "status", "--porcelain")).toBe("");
    expect(existsSync(at.home)).toBe(false);
  });

  it("a --root that is a subfolder of the work tree", () => {
    const at = repo("subfolder");
    writeFileSync(join(at.tree, "src/package.json"), "{}\n");
    const result = runInitLocal({ root: join(at.tree, "src") }, { env: at.env });
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toMatch(/is not the top folder of its git work tree/);
    expect(existsSync(at.home)).toBe(false);
  });

  it("a policy in the local folder the reader refuses, the other paths not written", () => {
    const at = repo("invalid");
    mkdirSync(join(at.folder, ".aletha"), { recursive: true });
    writeFileSync(join(at.folder, ".aletha/policy.json"), '{"schema":2}\n');
    const result = init(at);
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(new RegExp(`^init: ${at.folder}/\\.aletha/policy\\.json: `));
    expect(result.err.at(-1)).toBe("init: nothing was written");
    expect(readdirSync(join(at.folder, ".aletha"))).toEqual(["policy.json"]);
    expect(existsSync(join(at.folder, ".agents"))).toBe(false);
  });
});

describe("aletha init --local: the base of the local policy", SPAWNS, () => {
  const baseOf = (at: Repo): string | undefined =>
    parsePolicy(JSON.parse(readFileSync(join(at.folder, ".aletha/policy.json"), "utf8"))).base;

  it("base: the ref origin/HEAD points to, read locally", () => {
    const at = repo("origin-head");
    git(at.tree, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    git(at.tree, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    git(at.tree, "switch", "-q", "-c", "work");
    expect(init(at).code).toBe(0);
    expect(baseOf(at)).toBe("refs/remotes/origin/trunk");
  });

  it("base: without a remote, the current branch; an origin/HEAD that does not resolve is passed over", () => {
    const at = repo("no-remote");
    git(at.tree, "switch", "-q", "-c", "work");
    git(at.tree, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
    expect(init(at).code).toBe(0);
    expect(baseOf(at)).toBe("refs/heads/work");
  });

  it("base: on a detached HEAD without origin/HEAD it is refused naming --base", () => {
    const at = repo("detached");
    git(at.tree, "switch", "-q", "--detach");
    const result = init(at);
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(/^init: --base: HEAD is detached .* pass --base /);
    expect(existsSync(at.home)).toBe(false);
  });

  it("base: --base is taken as given, and one that is no full ref is refused", () => {
    const at = repo("option");
    git(at.tree, "switch", "-q", "--detach");
    const bad = init(at, { base: "main" });
    expect(bad.code).toBe(1);
    expect(bad.err[0]).toMatch(/^init: --base "main": expected a full ref name/);
    expect(existsSync(at.home)).toBe(false);
    expect(init(at, { base: "refs/heads/main" }).code).toBe(0);
    expect(baseOf(at)).toBe("refs/heads/main");
  });
});
