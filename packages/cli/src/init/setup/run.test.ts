import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  LINT_PRESET_ROWS,
  RATCHET_ESLINT_CONFIG_PATH,
  STOP_HOOK_HARNESSES,
  checkPhase,
  detectRepo,
  lintPresetAt,
  parseGateConfig,
  parsePolicy,
  protectedFiles,
  ratchetCommands,
  readInstalled,
  renderGateWorkflow,
} from "@aletha/core";
import type { SarifStep } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import packageJson from "../../../package.json" with { type: "json" };
import { initScratchGit } from "../../testing/index.ts";
import { runInit } from "./run.ts";

const FIXTURE = resolve(import.meta.dirname, "../../../../../fixtures/init/hooks");
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-run-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const MANIFEST = {
  name: "app",
  scripts: { test: "node --test" },
  dependencies: { next: "16.0.0" },
};
const ALL = "claude,codex,cursor,omp";
const PLUGIN = `eslint-plugin-aletha@${packageJson.version}`;
const RATCHET_ROWS = ["ratchet", "skills", "corrections", "feature-map", "map-drift"];
const HOOK_FILES = [
  ".claude/settings.json",
  ".codex/hooks.json",
  ".cursor/hooks.json",
  ".omp/hooks/pre/aletha.ts",
];
/** What `init` writes that a policy need not protect: a skill's other files, the queue, the ignore file, the manifest. */
const UNPROTECTED = [
  ".agents/skills/create-verification-skill",
  ".aletha/corrections.jsonl",
  ".gitignore",
  ".aletha/installed.json",
];
/** The generator skill's files as the template holds them. */
const GENERATOR_FILES = [
  "SKILL.md",
  "references/electron.md",
  "references/next.md",
  "references/no-driver.md",
  "references/web.md",
].map((file) => `.agents/skills/create-verification-skill/${file}`);

/** The step of Aletha's own rules that `init` plans on a root with a build tool, for the CLI `cli`. */
function ownRules(cli: string): SarifStep {
  return {
    id: "aletha-rules",
    run: `${cli} rules --out {reports}aletha-rules.sarif`,
    phase: "static",
    admission: [".aletha/gate.json"],
  };
}
const NPX_RULES = ownRules("npx aletha");

/** A fresh folder with `files` (path to text); a `package.json` unless `files` brings one. */
function repo(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  const all = { "package.json": JSON.stringify(MANIFEST), ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** Every path below `dir` with its file's text or its link's target: what a run may not change. */
function tree(dir: string): string {
  const paths = (readdirSync(dir, { recursive: true }) as string[]).sort();
  return JSON.stringify(
    paths.map((path) => {
      const stat = lstatSync(join(dir, path));
      if (stat.isSymbolicLink()) return [path, "->", readlinkSync(join(dir, path))];
      return [path, stat.isFile() ? readFileSync(join(dir, path), "utf8") : null];
    }),
  );
}

const read = (dir: string, path: string): string => readFileSync(join(dir, path), "utf8");

/** `sha256:` and the hex SHA-256 of the file's bytes on disk. */
const hashOnDisk = (dir: string, path: string): string =>
  `sha256:${createHash("sha256")
    .update(readFileSync(join(dir, path)))
    .digest("hex")}`;

/** The path and count lines of a run: between the six detection lines and `next:`, without `hooks:`. */
function report(out: readonly string[]): string[] {
  return out.slice(6, out.indexOf("next:")).filter((line) => !line.startsWith("hooks: "));
}

/** The `hooks:` lines of a run: which hooks each wired harness's file holds. */
function hookReport(out: readonly string[]): string[] {
  return out.filter((line) => line.startsWith("hooks: "));
}

function initWithOrigin(dir: string, url: string): void {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  initScratchGit({ cwd: dir, env, quiet: true });
  const args = ["remote", "add", "origin", url];
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

describe("aletha init on a repository without any of its files", () => {
  const dir = repo();
  const first = runInit({ root: dir, repo: "acme/shop", harness: ALL });

  it("prints the detection, then one line per path, the counts and the next steps", () => {
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.out.slice(0, 6)).toEqual([
      "stack: next (dependency next)",
      "package manager: npm (no packageManager field, no lockfile)",
      "typescript: no",
      "build tools: none",
      "harness: none",
      "ci: none",
    ]);
    expect(report(first.out)).toEqual([
      "created: .agents/skills/create-verification-skill",
      "created: .claude/skills",
      "created: .claude/settings.json",
      "created: .codex/hooks.json",
      "created: .cursor/hooks.json",
      "created: .omp/hooks/pre/aletha.ts",
      "created: .aletha/policy.json",
      "created: .aletha/gate.json",
      "created: .aletha/corrections.jsonl",
      "created: eslint.config.ratchet.mjs",
      "created: AGENTS.md",
      "created: .gitignore",
      "created: .aletha/installed.json",
      "init: 13 created, 0 updated, 0 kept",
    ]);
  });

  it("names the stop and edit hooks per harness, and that cursor and codex get no edit hook", () => {
    expect(hookReport(first.out)).toEqual([
      "hooks: claude: stop and edit hook in .claude/settings.json",
      "hooks: codex: stop hook in .codex/hooks.json; per-edit feedback is not wired for codex",
      "hooks: cursor: stop hook in .cursor/hooks.json; per-edit feedback is not wired for cursor",
      "hooks: omp: stop and edit hook in .omp/hooks/pre/aletha.ts",
    ]);
    expect(first.out.indexOf(hookReport(first.out)[0] ?? "")).toBe(
      first.out.indexOf("init: 13 created, 0 updated, 0 kept") - 4,
    );
    const settings = JSON.parse(read(dir, ".claude/settings.json")) as {
      hooks: { Stop: unknown[]; PostToolUse: { hooks: { command: string }[] }[] };
    };
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.PostToolUse[0]?.hooks[0]?.command).toBe(
      "npx aletha hook edit --harness claude",
    );
    expect(read(dir, ".omp/hooks/pre/aletha.ts")).toContain(
      'const EDIT_COMMAND = "npx aletha hook edit --harness omp";',
    );
  });

  it("writes files the product's own readers accept, with the detected command lines", () => {
    expect(parsePolicy(JSON.parse(read(dir, ".aletha/policy.json"))).board?.repo).toBe("acme/shop");
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual(["test", ...RATCHET_ROWS]);
    expect(gate.checks[0]).toMatchObject({ run: "npm run test" });
    expect(read(dir, ".claude/settings.json")).toContain("npx aletha hook stop --harness claude");
    expect(read(dir, "eslint.config.ratchet.mjs")).toContain("...aletha.configs.react.rules,");
    expect(read(dir, ".aletha/corrections.jsonl")).toBe("");
    expect(read(dir, ".gitignore")).toBe(".aletha/.cache/\n");
    expect(readlinkSync(join(dir, ".claude/skills"))).toBe("../.agents/skills");
    expect(read(dir, ".claude/skills/create-verification-skill/SKILL.md")).toContain(
      "name: create-verification-skill",
    );
  });

  it("writes a short AGENTS.md that names the real commands", () => {
    const text = read(dir, "AGENTS.md");
    expect(text.split("\n").length).toBeLessThanOrEqual(40);
    for (const command of [
      "`npx aletha gate run`",
      "npx aletha verify drive <feature> --record",
      "`create-verification-skill`",
      "npx aletha evidence run",
      "npx aletha correct add",
      "npx aletha ratchet update --eslint-json",
      "`.aletha/policy.json`",
    ]) {
      expect(text).toContain(command);
    }
  });

  it("names in AGENTS.md the admit command and the paths whose change the gate needs to accept it", () => {
    const text = read(dir, "AGENTS.md");
    expect(text).toContain(
      `\`${ratchetCommands({ cli: "npx aletha", eslint: "npx eslint" }).admit}\``,
    );
    expect(text).toContain(
      "only in a change to that config, the root `package.json` or its pnpm,\n  npm, Yarn or Bun lockfile; these are protected paths, so the code owner merges that change.",
    );
    expect(text).toContain("turning a rule on in `eslint.config.ratchet.mjs`");
  });

  it("pins the plugin in the install step before the baseline, generator, workflow and gate", () => {
    const steps = first.out.slice(first.out.indexOf("next:") + 1).join("\n");
    expect(steps.startsWith(`1. Install eslint, ${PLUGIN} as dev dependencies`)).toBe(true);
    expect(steps).toContain("npx aletha ratchet update --init --eslint-json");
    expect(steps).toContain(
      "npx aletha verify lint .agents/skills/verify-<app> --require-verified",
    );
    expect(steps).toContain(
      "npx aletha gate workflow --cli 'npx aletha' --install 'npm ci --ignore-scripts'",
    );
    expect(steps).toContain("git add .agents/skills/create-verification-skill .claude/skills");
    expect(steps).toMatch(/\n {3}npx aletha gate run$/);
    expect(steps).not.toContain("init --harness");
    expect(steps).not.toContain("AGENTS.md is yours");
  });

  it.each([
    ["devDependencies", "0.0.1"],
    ["dependencies", "^0.0.10"],
    ["devDependencies", `~${packageJson.version}-rc.1`],
  ])("pins the plugin in an update for %s at %s without editing the manifest", (field, version) => {
    const manifest = JSON.stringify({ [field]: { "eslint-plugin-aletha": version } });
    const root = repo({ "package.json": manifest });
    const result = runInit({ root, repo: "acme/shop" });
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain(`1. Update to ${PLUGIN} and install eslint`);
    expect(read(root, "package.json")).toBe(manifest);
  });

  const newer = `${String(Number(packageJson.version.split(".")[0]) + 1)}.0.0`;
  it.each([packageJson.version, newer, "latest", "workspace:*"])(
    "pins the plugin without claiming %s needs an update",
    (version) => {
      const devDependencies = { "eslint-plugin-aletha": version };
      const root = repo({ "package.json": JSON.stringify({ devDependencies }) });
      const result = runInit({ root, repo: "acme/shop" });
      expect(result.code).toBe(0);
      expect(result.out.join("\n")).toContain(`1. Install eslint, ${PLUGIN} as dev dependencies`);
      expect(result.out.join("\n")).not.toContain("Update to");
    },
  );

  it("pins the plugin update even when the baseline already exists", () => {
    const root = repo({
      "package.json": JSON.stringify({ devDependencies: { "eslint-plugin-aletha": "~0.0.1" } }),
      ".aletha/baseline.json": "{}",
    });
    const result = runInit({ root, repo: "acme/shop" });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`1. Update to ${PLUGIN} (init changes no manifest).`);
    expect(result.out.join("\n")).not.toContain("ratchet update --init");
  });

  it("imports the plugin by its npm name eslint-plugin-aletha, and no written file names the workspace package", () => {
    expect(read(dir, "eslint.config.ratchet.mjs").split("\n")[0]).toBe(
      'import aletha from "eslint-plugin-aletha";',
    );
    expect(tree(dir)).not.toContain("@aletha/eslint-plugin");
    expect(first.out.join("\n")).not.toContain("@aletha/eslint-plugin");
  });

  it("protects every path it wrote with the policy it wrote, but for the four it need not", () => {
    const { protectedPaths } = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const written = report(first.out)
      .slice(0, -1)
      .map((line) => line.replace("created: ", ""));
    const open = written.filter((path) => protectedFiles([path], protectedPaths).length === 0);
    expect(open).toEqual(UNPROTECTED);
    expect(protectedFiles([".github/workflows/aletha.yml"], protectedPaths)).toHaveLength(1);
    expect(
      protectedFiles([".agents/skills/create-verification-skill/SKILL.md"], protectedPaths),
    ).toHaveLength(1);
  });

  it("writes the installed manifest with each templated path it created and the run's inputs", () => {
    const manifest = readInstalled(read(dir, ".aletha/installed.json"));
    expect(manifest.inputs).toEqual({
      cli: "npx aletha",
      harnesses: ["claude", "omp", "cursor", "codex"],
      repo: "acme/shop",
    });
    expect(Object.keys(manifest.files).sort()).toEqual(
      [
        ...GENERATOR_FILES,
        ".aletha/policy.json",
        ".aletha/gate.json",
        "eslint.config.ratchet.mjs",
        "AGENTS.md",
      ].sort(),
    );
    for (const [path, entry] of Object.entries(manifest.files)) {
      expect(entry).toEqual({ written: hashOnDisk(dir, path), rendered: hashOnDisk(dir, path) });
    }
  });

  it("changes nothing on a second run and says so", () => {
    const before = tree(dir);
    const second = runInit({ root: dir, repo: "acme/shop", harness: ALL });
    expect(second.code).toBe(0);
    expect(tree(dir)).toBe(before);
    expect(report(second.out).at(-1)).toBe("init: 0 created, 0 updated, 13 kept");
    expect(second.out).toContain("kept: .aletha/installed.json");
    expect(report(second.out).filter((line) => !line.startsWith("kept: "))).toHaveLength(1);
    const steps = second.out.slice(second.out.indexOf("next:") + 1).join("\n");
    expect(steps).not.toContain("Commit what init wrote");
    expect(steps).not.toContain("AGENTS.md is yours");
  });

  it("adds only the harness that is missing on a later run", () => {
    const partial = repo();
    runInit({ root: partial, repo: "acme/shop", harness: "claude" });
    const files = readInstalled(read(partial, ".aletha/installed.json")).files;
    const later = runInit({ root: partial, harness: "claude,cursor" });
    expect(report(later.out).filter((line) => !line.startsWith("kept: "))).toEqual([
      "created: .cursor/hooks.json",
      "updated: .aletha/installed.json",
      "init: 1 created, 1 updated, 9 kept",
    ]);
    expect(readInstalled(read(partial, ".aletha/installed.json"))).toEqual({
      version: 1,
      inputs: { cli: "npx aletha", harnesses: ["claude", "cursor"], repo: "acme/shop" },
      files,
    });
  });
});

describe("aletha init on a repository that has some of the files", () => {
  it("merges its stop hook into a hook file and keeps the hooks that are there", () => {
    const dir = mkdtempSync(join(SCRATCH, "hooks-"));
    cpSync(FIXTURE, dir, { recursive: true });
    const result = runInit({ root: dir, repo: "acme/shop" });
    expect(result.out[4]).toBe("harness: claude (.claude)");
    expect(report(result.out)).toContain("updated: .claude/settings.json");
    expect(report(result.out).at(-1)).toBe("init: 9 created, 1 updated, 0 kept");
    const settings = JSON.parse(read(dir, ".claude/settings.json")) as {
      permissions: unknown;
      hooks: { PreToolUse: unknown[]; Stop: { hooks: { command: string }[] }[] };
    };
    expect(settings.permissions).toEqual({ allow: ["Bash(npm run lint)"] });
    expect(settings.hooks.PreToolUse).toHaveLength(1);
    expect(settings.hooks.Stop.map((group) => group.hooks[0]?.command)).toEqual([
      "node scripts/notify.mjs",
      "npx aletha hook stop --harness claude",
    ]);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.slice(0, 2)).toMatchObject([
      { id: "lint", run: "npm run lint" },
      { id: "test", run: "npm run test" },
    ]);
    expect(read(dir, "eslint.config.ratchet.mjs")).toContain("parser: tseslint.parser");
    const steps = result.out.slice(result.out.indexOf("next:") + 1).join("\n");
    expect(steps).toContain(`Install eslint, ${PLUGIN}, typescript-eslint as dev`);
  });

  it("never touches an AGENTS.md that exists and prints the text to add", () => {
    const dir = repo({ "AGENTS.md": "# Ours\n\nBe kind.\n" });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(read(dir, "AGENTS.md")).toBe("# Ours\n\nBe kind.\n");
    expect(report(result.out)).toContain("kept: AGENTS.md");
    const steps = result.out.slice(result.out.indexOf("next:") + 1);
    expect(steps).toContain("4. AGENTS.md is yours and was not touched. Add this to it:");
    expect(steps).toContain("   ## The gate");
    expect(steps.join("\n")).toContain("`npx aletha gate run` runs every check");
  });

  it("keeps a valid policy, gate config, ratchet config and queue byte for byte", () => {
    const policy = `${JSON.stringify({
      schema: 1,
      board: { repo: "acme/other" },
      branchPrefix: "bot/",
      wip: { maxInProgress: 3 },
      protectedPaths: ["only/this/**"],
      autoMerge: { enabled: false, mode: "native", method: "squash" },
    })}\n`;
    const files = {
      ".aletha/policy.json": policy,
      ".aletha/gate.json": '{"schema":1,"checks":[{"id":"own","run":"true"}]}',
      ".aletha/corrections.jsonl": "",
      "eslint.config.ratchet.mjs": "export default [];\n",
      ".gitignore": "node_modules\n/.aletha/.cache\n",
    };
    const dir = repo(files);
    const result = runInit({ root: dir, harness: "omp" });
    expect(result.code).toBe(0);
    for (const [path, text] of Object.entries(files)) {
      expect(read(dir, path)).toBe(text);
      expect(report(result.out)).toContain(`kept: ${path}`);
    }
    expect(report(result.out).at(-1)).toBe("init: 4 created, 0 updated, 5 kept");
  });

  it("appends the cache line to a .gitignore without it, keeping what is there", () => {
    const dir = repo({ ".gitignore": "node_modules\ndist" });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(report(result.out)).toContain("updated: .gitignore");
    expect(read(dir, ".gitignore")).toBe("node_modules\ndist\n.aletha/.cache/\n");
  });

  it("keeps a .claude/skills folder of the repository's own and says how to link the skill", () => {
    const dir = repo({ ".claude/skills/ours/SKILL.md": "ours\n" });
    const result = runInit({ root: dir, repo: "acme/shop" });
    expect(result.code).toBe(0);
    expect(report(result.out)).toContain("kept: .claude/skills");
    expect(lstatSync(join(dir, ".claude/skills")).isDirectory()).toBe(true);
    expect(result.out.join("\n")).toContain(
      "ln -s ../../.agents/skills/create-verification-skill .claude/skills/create-verification-skill",
    );
  });
});

describe("aletha init: the inputs", () => {
  it("writes the gate workflow only for a repository on GitHub Actions, as the renderer gives it", () => {
    const dir = repo({
      "package.json": JSON.stringify({ ...MANIFEST, packageManager: "pnpm@11.25.0" }),
      ".github/workflows/ci.yml": "",
    });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(report(result.out)).toContain("created: .github/workflows/aletha.yml");
    expect(read(dir, ".github/workflows/aletha.yml")).toBe(
      renderGateWorkflow({
        cli: "pnpm exec aletha",
        install: "corepack enable && pnpm install --frozen-lockfile --ignore-scripts",
      }),
    );
    const steps = result.out.join("\n");
    expect(steps).toContain(
      "make aletha/guardrails, aletha/evidence and aletha/feature-map required",
    );
    expect(steps).not.toContain("gate workflow");
  });

  it("gives Yarn 1 its own install words in the workflow", () => {
    const dir = repo({
      "package.json": JSON.stringify({ ...MANIFEST, packageManager: "yarn@1.22.22" }),
      ".github/workflows/ci.yml": "",
    });
    runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(read(dir, ".github/workflows/aletha.yml")).toContain(
      "corepack enable && yarn install --frozen-lockfile --ignore-scripts",
    );
  });

  it("writes the workflow toolchain of a build tool after setup-node and before the npm installs", () => {
    const dir = repo({
      "package-lock.json": "{}",
      "pom.xml": "<project/>",
      ".github/workflows/ci.yml": "",
    });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(result.code).toBe(0);
    const text = read(dir, ".github/workflows/aletha.yml");
    expect(text).toBe(
      renderGateWorkflow({
        cli: "npx aletha",
        install: "npm ci --ignore-scripts",
        buildTools: ["maven"],
        rootEntries: readdirSync(dir),
      }),
    );
    const judge = text.slice(text.indexOf("  judge:"), text.indexOf("  publish:"));
    const at = (needle: string): number => judge.indexOf(needle);
    expect(at("uses: actions/setup-node@")).toBeGreaterThan(0);
    expect(at("uses: actions/setup-java@")).toBeGreaterThan(at("uses: actions/setup-node@"));
    expect(at("- name: Install base/")).toBeGreaterThan(at("uses: actions/setup-java@"));
    expect(at("- name: Install pr/")).toBeGreaterThan(at("- name: Install base/"));
    expect(judge).toContain("run: npm ci --ignore-scripts");
    expect(text.slice(text.indexOf("  publish:"))).not.toContain("setup-java");
  });

  it("writes the workflow without build tools as before and names no --root in its command", () => {
    const files = { "package-lock.json": "{}" };
    const written = repo({ ...files, ".github/workflows/ci.yml": "" });
    expect(runInit({ root: written, repo: "acme/shop", harness: "codex" }).code).toBe(0);
    expect(read(written, ".github/workflows/aletha.yml")).toBe(
      renderGateWorkflow({ cli: "npx aletha", install: "npm ci --ignore-scripts" }),
    );
    const printed = runInit({ root: repo(files), repo: "acme/shop", harness: "codex" });
    expect(printed.out).toContain(
      "   npx aletha gate workflow --cli 'npx aletha' --install 'npm ci --ignore-scripts'",
    );
  });

  it("writes the build tool rows next to the script rows and the ratchet, as the parser reads them", () => {
    const dir = repo({ "pom.xml": "<project/>", mvnw: "#!/bin/sh\n" });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(result.code).toBe(0);
    expect(result.out).toContain("build tools: maven (pom.xml)");
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(
      gate.checks.slice(0, 3).map((check) => `${check.id}=${"run" in check ? check.run : ""}`),
    ).toEqual([
      "test=npm run test",
      "maven-verify=./mvnw -B verify",
      `ratchet=${ratchetCommands({ cli: "npx aletha", eslint: "npx eslint", sarifSteps: [NPX_RULES] }).check}`,
    ]);
  });

  it("sets up rival Python lockfiles without their build tool rows or toolchains and names both as a next step", () => {
    const dir = repo({
      "pyproject.toml": "",
      "uv.lock": "",
      "poetry.lock": "",
      "go.mod": "",
      ".github/workflows/ci.yml": "",
    });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(result.code).toBe(0);
    // The stale lockfile's install would fail the judge before the gate: neither tool is set up.
    const workflow = read(dir, ".github/workflows/aletha.yml");
    expect(workflow).toContain("uses: actions/setup-go@");
    expect(workflow).not.toMatch(/setup-uv|setup-python|Install pr\/ \((?:uv|poetry)\)/);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.slice(0, 3).map((check) => check.id)).toEqual([
      "test",
      "go-test",
      "ratchet",
    ]);
    expect(result.out.join("\n")).toContain(
      [
        "uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one, then add the remaining tool's row to the checks of .aletha/gate.json, after the script rows (init wrote neither), one of:",
        '   {"id":"pytest","run":"poetry run pytest"}',
        '   {"id":"pytest","run":"uv run pytest"}',
      ].join("\n"),
    );
  });

  it("writes --cli into every file that calls the CLI", () => {
    const dir = repo({ ".github/workflows/ci.yml": "" });
    runInit({ root: dir, repo: "acme/shop", harness: ALL, cli: " node tools/aletha.mjs " });
    for (const path of [...HOOK_FILES, ".aletha/gate.json", "AGENTS.md"]) {
      expect(read(dir, path)).toContain("node tools/aletha.mjs ");
      expect(read(dir, path)).not.toContain("npx aletha");
    }
    expect(read(dir, ".github/workflows/aletha.yml")).toContain(
      "node tools/aletha.mjs gate run --phase static",
    );
  });

  it("wires no harness when none is detected or named, and names the command that adds one", () => {
    const dir = repo();
    const result = runInit({ root: dir, repo: "acme/shop" });
    expect(result.code).toBe(0);
    expect(
      HOOK_FILES.filter((path) => lstatSync(join(dir, path), { throwIfNoEntry: false })),
    ).toEqual([]);
    expect(result.out.join("\n")).toContain("npx aletha init --harness <name>");
  });

  it("can wire every harness the detection can name", () => {
    const detected = detectRepo({
      entries: [".claude", "CLAUDE.md", ".codex", ".cursor", ".cursorrules", ".omp"],
      workflows: [],
      packageJson: { json: MANIFEST },
    });
    if (!("detection" in detected)) throw new Error("expected a detection");
    const names: string[] = detected.detection.harnesses.map((harness) => harness.value);
    expect(names).toHaveLength(4);
    expect(
      names.filter((name) => !(STOP_HOOK_HARNESSES as readonly string[]).includes(name)),
    ).toEqual([]);
  });

  it.each([
    ["git@github.com:acme/shop.git", "acme/shop"],
    ["https://github.com/acme/web-app", "acme/web-app"],
    ["ssh://git@github.com/acme/shop.io.git", "acme/shop.io"],
  ])("takes the repository from the remote origin %s", (url, expected) => {
    const dir = repo();
    initWithOrigin(dir, url);
    const result = runInit({ root: dir, harness: "codex" });
    expect(result.code).toBe(0);
    expect(parsePolicy(JSON.parse(read(dir, ".aletha/policy.json"))).board?.repo).toBe(expected);
  });

  it("does not take the remote of a repository that only contains the root", () => {
    const outer = repo();
    initWithOrigin(outer, "git@github.com:acme/outer.git");
    mkdirSync(join(outer, "inner"));
    writeFileSync(join(outer, "inner/package.json"), JSON.stringify(MANIFEST));
    const result = runInit({ root: join(outer, "inner"), harness: "codex" });
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(/^init: \.aletha\/policy\.json: .*pass --repo <owner>\/<repo>$/);
    expect(readdirSync(join(outer, "inner"))).toEqual(["package.json"]);
  });
});

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
/** This checkout's CLI as the written files call it; quoted, so a path with spaces works. */
const CLI = `node ${JSON.stringify(join(REPO_ROOT, "packages/cli/src/bin.ts"))}`;
/** Inherited `GIT_*` and `ALETHA_*` variables would point git elsewhere or change what the hook does. */
const HOOK_ENV = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith("GIT_") && !key.startsWith("ALETHA_"),
  ),
);

/** Runs `command` through the shell in `dir`, as a harness runs a hook's command line. */
function shell(command: string, dir: string, stdin = "") {
  return spawnSync(command, {
    shell: true,
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env: HOOK_ENV,
  });
}

/**
 * The install `init` names as its first next step, without a package manager: ESLint and the
 * plugin's sources linked from this checkout into the repository's `node_modules`, so `npx eslint`
 * and the written config's `import aletha from "eslint-plugin-aletha"` resolve.
 */
function linkInstall(dir: string): void {
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  symlinkSync(join(REPO_ROOT, "node_modules/eslint"), join(dir, "node_modules/eslint"));
  symlinkSync("../eslint/bin/eslint.js", join(dir, "node_modules/.bin/eslint"));
  symlinkSync(
    join(REPO_ROOT, "packages/eslint-plugin"),
    join(dir, "node_modules/eslint-plugin-aletha"),
  );
}

const GRADE = `export function grade(score) {
  if (score > 90) return "a";
  if (score > 80) return "b";
  if (score > 70) return "c";
  return "d";
}
`;

describe("aletha init: the edit command of the gate it writes", () => {
  it("reports a new complexity violation of an edited file through the edit hook, nothing for a clean edit", () => {
    const dir = repo({
      "package.json": JSON.stringify({ name: "app" }),
      "src/app.js": "export const one = 1;\n",
    });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "claude", cli: CLI });
    expect(result.code).toBe(0);
    linkInstall(dir);
    // The ratchet config init writes has no size or complexity thresholds, only the plugin's
    // presets; a repository adds a threshold, as this one does, and creates its baseline after.
    const written = read(dir, RATCHET_ESLINT_CONFIG_PATH);
    const anchor = "    rules: {\n      ...aletha.configs.node.rules,";
    expect(written).toContain(anchor);
    const threshold = anchor.replace("{\n", '{\n      complexity: ["error", 3],\n');
    writeFileSync(join(dir, RATCHET_ESLINT_CONFIG_PATH), written.replace(anchor, threshold));
    const baseline = shell(ratchetCommands({ cli: CLI, eslint: "npx eslint" }).init, dir);
    expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0);

    const settings = JSON.parse(read(dir, ".claude/settings.json")) as {
      hooks: { PostToolUse: { hooks: { command: string }[] }[] };
    };
    const command = settings.hooks.PostToolUse[0]?.hooks[0]?.command ?? "";
    expect(command).toBe(`${CLI} hook edit --harness claude`);
    const payload = (path: string) =>
      JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        tool_input: { file_path: join(dir, path) },
        tool_response: { success: true },
      });
    const edited = (path: string) => shell(command, dir, payload(path));
    const editReports = () =>
      readdirSync(join(dir, ".aletha/.cache")).filter((name) =>
        name.startsWith("ratchet-eslint-edit"),
      );

    writeFileSync(join(dir, "src/app.js"), GRADE);
    const red = edited("src/app.js");
    expect(red.status, red.stderr).toBe(0);
    const output = JSON.parse(red.stdout) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(output.hookSpecificOutput.additionalContext).toContain("ratchet");
    expect(output.hookSpecificOutput.additionalContext).toMatch(/src\/app\.js.*complexity/);
    expect(editReports()).toEqual([]);

    // Two edit runs at the same time each judge their own file with a report of their own.
    writeFileSync(join(dir, "src/other.js"), GRADE);
    writeFileSync(join(dir, "app.json"), payload("src/app.js"));
    writeFileSync(join(dir, "other.json"), payload("src/other.js"));
    const both = shell(
      `${command} < app.json > app.out & ${command} < other.json > other.out & wait`,
      dir,
    );
    expect(both.status, both.stderr).toBe(0);
    expect(read(dir, "app.out")).toMatch(/src\/app\.js.*complexity/);
    expect(read(dir, "other.out")).toMatch(/src\/other\.js.*complexity/);
    expect(editReports()).toEqual([]);

    writeFileSync(join(dir, "src/clean.js"), "export const two = 2;\n");
    for (const path of ["src/clean.js", "package.json"]) {
      const clean = edited(path);
      expect([clean.status, clean.stdout, clean.stderr]).toEqual([0, "", ""]);
    }
  }, 60_000);
});

/** A fresh folder with the manifest `manifest` (name to text), `files` and no `package.json`. */
function manifestRepo(
  manifest: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>>,
): string {
  const dir = mkdtempSync(join(SCRATCH, "manifest-"));
  for (const [path, text] of Object.entries({ ...manifest, ...files })) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** A fresh folder with a Cargo manifest and `files` (path to text), and no `package.json`. */
function cargoRepo(files: Readonly<Record<string, string>> = {}): string {
  return manifestRepo({ "Cargo.toml": '[package]\nname = "app"\n' }, files);
}

/** The same with Composer's manifest. */
function composerRepo(files: Readonly<Record<string, string>> = {}): string {
  return manifestRepo({ "composer.json": '{ "name": "acme/app" }\n' }, files);
}

/** The same with Maven's manifest: a build tool without a lint preset (`LINT_PRESET_ROWS`). */
function mavenRepo(files: Readonly<Record<string, string>> = {}): string {
  return manifestRepo({ "pom.xml": "<project/>\n" }, files);
}

describe("aletha init on a root without package.json", () => {
  const CLI = "npx --yes aletha@0.0.0";
  const dir = mavenRepo({ ".github/workflows/ci.yml": "" });
  const HARNESSES = "claude,codex,omp";
  const first = runInit({ root: dir, cli: CLI, repo: "o/r", harness: HARNESSES });
  const steps = (out: readonly string[]): string => out.slice(out.indexOf("next:") + 1).join("\n");
  const commands = ratchetCommands({ cli: CLI, sarifSteps: [ownRules(CLI)] });

  it("writes the skill, hooks, policy, a gate config whose ratchet runs Aletha's own rules, a workflow without npm install, and no ratchet config", () => {
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.out.slice(0, 4)).toEqual([
      "stack: none (no package.json)",
      "package manager: none (no package.json)",
      "typescript: no",
      "build tools: maven (pom.xml)",
    ]);
    expect(report(first.out)).toEqual([
      "created: .agents/skills/create-verification-skill",
      "created: .claude/skills",
      "created: .claude/settings.json",
      "created: .codex/hooks.json",
      "created: .omp/hooks/pre/aletha.ts",
      "created: .aletha/policy.json",
      "created: .aletha/gate.json",
      "created: .aletha/corrections.jsonl",
      "created: .github/workflows/aletha.yml",
      "created: AGENTS.md",
      "created: .gitignore",
      "created: .aletha/installed.json",
      "init: 12 created, 0 updated, 0 kept",
    ]);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual(["maven-verify", ...RATCHET_ROWS]);
    expect(gate.checks.find((check) => check.id === "ratchet")).toMatchObject({
      run: commands.check,
      phase: "static",
    });
    expect(parsePolicy(JSON.parse(read(dir, ".aletha/policy.json"))).board?.repo).toBe("o/r");
    expect(read(dir, ".claude/settings.json")).toContain(`${CLI} hook stop --harness claude`);
    expect(read(dir, ".claude/settings.json")).not.toContain("hook edit");
    const omp = read(dir, ".omp/hooks/pre/aletha.ts");
    expect(omp).toContain(
      `const STOP_COMMAND = ${JSON.stringify(`${CLI} hook stop --harness omp`)};`,
    );
    expect(omp).not.toMatch(/EDIT_COMMAND|hook edit|tool_result/);
    expect(hookReport(first.out)).toEqual([
      "hooks: claude: stop hook in .claude/settings.json; no edit hook: no row of the gate takes edited files",
      "hooks: codex: stop hook in .codex/hooks.json; per-edit feedback is not wired for codex",
      "hooks: omp: stop hook in .omp/hooks/pre/aletha.ts; no edit hook: no row of the gate takes edited files",
    ]);
    expect(read(dir, ".github/workflows/aletha.yml")).toBe(
      renderGateWorkflow({ cli: CLI, buildTools: ["maven"], rootEntries: readdirSync(dir) }),
    );
    expect(readdirSync(dir)).not.toContain(RATCHET_ESLINT_CONFIG_PATH);
    expect(Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files)).toEqual([
      ...GENERATOR_FILES,
      ".aletha/gate.json",
      ".aletha/policy.json",
      ".github/workflows/aletha.yml",
      "AGENTS.md",
    ]);
  });

  it("writes an AGENTS.md whose ratchet rules name aletha and .aletha/gate.json", () => {
    const agents = read(dir, "AGENTS.md");
    expect(agents).toContain(`- After upgrading aletha,\n`);
    expect(agents).toContain(`  \`${commands.admit}\``);
    expect(agents).toContain(
      "  The gate accepts them only in a change to a file under `.aletha/ratchet/` or `.aletha/gate.json`;",
    );
  });

  it("names in the next steps without eslint the baseline of Aletha's own rules, and keeps every path on a second run", () => {
    const text = `${steps(first.out)}\n${read(dir, "AGENTS.md")}`;
    expect(text).not.toMatch(/eslint/i);
    expect(steps(first.out)).toContain(
      `1. Create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n2. Run the \`create-verification-skill\` skill`,
    );
    expect(steps(first.out)).toContain(
      `Run the gate. Until the baseline and the verify skill exist, ratchet, feature-map and map-drift are red, each with its fix:\n   ${CLI} gate run`,
    );
    const before = tree(dir);
    const second = runInit({ root: dir, cli: CLI, harness: HARNESSES });
    expect(second.code).toBe(0);
    expect(tree(dir)).toBe(before);
    expect(report(second.out).filter((line) => !line.startsWith("kept: "))).toEqual([
      "init: 0 created, 0 updated, 12 kept",
    ]);
  });

  it("sets up Rust in the workflow without package.json, keeps it on a second run and names --root . in its command", () => {
    const files = { "Cargo.lock": "version = 4\n" };
    const written = cargoRepo({ ...files, ".github/workflows/ci.yml": "" });
    expect(runInit({ root: written, cli: CLI, repo: "o/r", harness: "codex" }).code).toBe(0);
    const text = read(written, ".github/workflows/aletha.yml");
    expect(text).toContain("uses: actions-rust-lang/setup-rust-toolchain@");
    expect(text).toContain(
      "- name: Install pr/ (cargo)\n        working-directory: pr\n        run: cargo fetch --locked\n",
    );
    expect(text).not.toMatch(/Install base\/|npm|corepack/);
    const second = runInit({ root: written, cli: CLI, harness: "codex" });
    expect(second.out).toContain("kept: .github/workflows/aletha.yml");
    expect(read(written, ".github/workflows/aletha.yml")).toBe(text);
    const noCi = cargoRepo(files);
    const printed = runInit({ root: noCi, cli: CLI, repo: "o/r", harness: "codex" });
    expect(printed.out).toContain(`   ${CLI} gate workflow --cli '${CLI}' --root .`);
    expect(
      renderGateWorkflow({ cli: CLI, buildTools: ["cargo"], rootEntries: readdirSync(noCi) }),
    ).toBe(text);
  });

  it("prints the AGENTS.md text and the gate workflow command for such a root without eslint and without --install", () => {
    const own = mavenRepo({ "AGENTS.md": "# Ours\n" });
    const result = runInit({ root: own, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.code).toBe(0);
    const text = steps(result.out);
    expect(text).toContain("AGENTS.md is yours and was not touched. Add this to it:");
    expect(text).toContain(`\`${CLI} correct add --class <class>`);
    expect(text).toContain(`   ${CLI} gate workflow --cli 'npx --yes aletha@0.0.0' --root .\n`);
    expect(text).toContain(`  \`${commands.admit}\``);
    expect(text).not.toMatch(/eslint|--install/i);
  });

  it("pins the running aletha without --cli in the hooks, gate config, workflow, next steps and installed manifest", () => {
    const pinned = `npx --yes aletha@${packageJson.version}`;
    const own = cargoRepo({ ".github/workflows/ci.yml": "" });
    const result = runInit({ root: own, repo: "o/r", harness: "claude" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(read(own, ".claude/settings.json")).toContain(`${pinned} hook stop --harness claude`);
    expect(read(own, ".aletha/gate.json")).toContain(pinned);
    expect(read(own, ".github/workflows/aletha.yml")).toBe(
      renderGateWorkflow({ cli: pinned, buildTools: ["cargo"], rootEntries: readdirSync(own) }),
    );
    expect(steps(result.out)).toContain(`   ${pinned} gate run`);
    expect(readInstalled(read(own, ".aletha/installed.json")).inputs.cli).toBe(pinned);
  });
});

describe("aletha init on a root with a lint preset", () => {
  const CLI = "npx --yes aletha@0.0.0";
  const RUFF = LINT_PRESET_ROWS.uv;
  const steps = (out: readonly string[]): string => out.slice(out.indexOf("next:") + 1).join("\n");
  /** The `run` and `edit` rows of the gate config written in `dir`, as the parser reads them. */
  const runRows = (dir: string) =>
    parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json"))).checks.flatMap((check) =>
      "run" in check ? [check] : [],
    );

  it("writes the ruff preset on a python root without package.json", () => {
    if (RUFF === undefined) throw new Error("uv has no lint preset");
    const dir = mkdtempSync(join(SCRATCH, "uv-"));
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "app"\n');
    writeFileSync(join(dir, "uv.lock"), "version = 1\n");
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("created: .aletha/ratchet/ruff.toml");
    expect(read(dir, ".aletha/ratchet/ruff.toml")).toBe(RUFF.config.text);
    const commands = ratchetCommands({ cli: CLI, sarifSteps: [RUFF.step, ownRules(CLI)] });
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual(["pytest", ...RATCHET_ROWS]);
    const row = runRows(dir).find((check) => check.id === "ratchet");
    expect(row).toMatchObject({ id: "ratchet", run: commands.check, phase: "static" });
    expect(row?.edit).toBeUndefined();
    expect(row?.fix).toContain("install its tool (ruff with `uv add --dev ruff`) and repair");
    expect(row?.run).toContain(
      "( uv run --no-sync ruff check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif --output-file .aletha/.cache/ratchet-ruff/ruff.sarif --exit-zero . )",
    );
    expect(Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files)).toContain(
      ".aletha/ratchet/ruff.toml",
    );
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles([".aletha/ratchet/ruff.toml"], policy.protectedPaths)).toHaveLength(1);
    expect(steps(result.out)).toContain(
      `1. Install ruff with \`uv add --dev ruff\` (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n`,
    );
    expect(steps(result.out)).toContain(
      "Until the baseline and the verify skill exist, ratchet, feature-map and map-drift are red",
    );
    const agents = read(dir, "AGENTS.md");
    expect(agents).toContain(`  \`${commands.admit}\``);
    expect(agents).toContain(
      "- After upgrading ruff or aletha or turning a rule on in `.aletha/ratchet/ruff.toml`,",
    );
    expect(agents).toContain(
      "  The gate accepts them only in a change to a file under `.aletha/ratchet/`, `pyproject.toml`, `uv.lock` or `.aletha/gate.json`;",
    );
  });

  it("runs ESLint and ruff in one ratchet row on a root with package.json and uv.lock", () => {
    if (RUFF === undefined) throw new Error("uv has no lint preset");
    const dir = repo({ "pyproject.toml": '[project]\nname = "app"\n', "uv.lock": "" });
    const result = runInit({ root: dir, repo: "acme/shop", harness: "claude" });
    expect(result.code).toBe(0);
    expect(report(result.out)).toEqual(
      expect.arrayContaining([
        `created: ${RATCHET_ESLINT_CONFIG_PATH}`,
        "created: .aletha/ratchet/ruff.toml",
      ]),
    );
    const commands = ratchetCommands({
      cli: "npx aletha",
      eslint: "npx eslint",
      sarifSteps: [RUFF.step, NPX_RULES],
    });
    const ratchets = runRows(dir).filter(({ id }) => id.startsWith("ratchet"));
    expect(ratchets).toHaveLength(1);
    expect(ratchets[0]).toMatchObject({ id: "ratchet", run: commands.check, phase: "static" });
    expect(ratchets[0]?.run).toMatch(
      /eslint[^]* && rm -rf \.aletha\/\.cache\/ratchet-ruff [^]* && rm -rf \.aletha\/\.cache\/ratchet-aletha-rules [^]*--eslint-json \.aletha\/\.cache\/ratchet-eslint\.json --sarif \.aletha\/\.cache\/ratchet-ruff\/\*\.sarif \.aletha\/\.cache\/ratchet-aletha-rules\/\*\.sarif /,
    );
    expect(ratchets[0]?.edit).toContain("ratchet check --files");
    expect(steps(result.out)).toContain(
      `1. Install eslint, ${PLUGIN} as dev dependencies and ruff with \`uv add --dev ruff\` (init changes no manifest)`,
    );
    expect(read(dir, "AGENTS.md")).toContain(`  \`${commands.update}\``);
  });

  it("writes the golangci-lint preset on a go root without package.json", () => {
    const GOLANGCI = LINT_PRESET_ROWS.go;
    if (GOLANGCI === undefined) throw new Error("go has no lint preset");
    const dir = mkdtempSync(join(SCRATCH, "go-"));
    writeFileSync(join(dir, "go.mod"), "module example.com/app\n\ngo 1.26.0\n");
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("created: .aletha/ratchet/.golangci.yml");
    expect(read(dir, ".aletha/ratchet/.golangci.yml")).toBe(GOLANGCI.config.text);
    const commands = ratchetCommands({ cli: CLI, sarifSteps: [GOLANGCI.step, ownRules(CLI)] });
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual(["go-test", ...RATCHET_ROWS]);
    const row = runRows(dir).find((check) => check.id === "ratchet");
    expect(row).toMatchObject({ id: "ratchet", run: commands.check, phase: "static" });
    const install =
      "golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`";
    expect(row?.fix).toContain(`install its tool (${install}) and repair`);
    expect(row?.run).toContain(
      "( packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config .aletha/ratchet/.golangci.yml --output.text.path stderr --output.sarif.path .aletha/.cache/ratchet-golangci-lint/golangci-lint.sarif --issues-exit-code 0 $packages )",
    );
    expect(row?.run).toContain(
      "--admit-new-rules-if-changed .aletha/ratchet go.mod go.sum .aletha/gate.json",
    );
    expect(Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files)).toContain(
      ".aletha/ratchet/.golangci.yml",
    );
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(
      protectedFiles([".aletha/ratchet/.golangci.yml", "go.mod", "go.sum"], policy.protectedPaths),
    ).toHaveLength(3);
    expect(steps(result.out)).toContain(
      `1. Install ${install} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n`,
    );
    expect(read(dir, "AGENTS.md")).toContain(`  \`${commands.admit}\``);
  });

  it("writes the clippy preset on a cargo root: the config and a ratchet-exec row, --locked with Cargo.lock", () => {
    const CLIPPY = LINT_PRESET_ROWS.cargo;
    if (CLIPPY === undefined) throw new Error("cargo has no lint preset");
    const dir = cargoRepo({ "Cargo.lock": "version = 4\n" });
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("created: .aletha/ratchet/clippy.toml");
    expect(read(dir, ".aletha/ratchet/clippy.toml")).toBe(CLIPPY.config.text);
    const [step] = lintPresetAt(CLIPPY, ["Cargo.lock"]).steps;
    if (step === undefined) throw new Error("clippy has no step");
    const commands = ratchetCommands({ cli: CLI, sarifSteps: [step, ownRules(CLI)] });
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual([
      "cargo-test",
      "ratchet-exec",
      ...RATCHET_ROWS,
    ]);
    const exec = runRows(dir).find((check) => check.id === "ratchet-exec");
    if (exec === undefined) throw new Error("no ratchet-exec row");
    expect(exec.run).toBe(commands.checkExec);
    expect(checkPhase(exec)).toBe("exec");
    expect(exec.run).toContain(
      "( CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy --locked --workspace --all-targets --message-format=json -- --cap-lints warn --force-warn clippy::cognitive_complexity --force-warn clippy::too_many_arguments --force-warn clippy::too_many_lines --force-warn clippy::excessive_nesting > .aletha/.cache/ratchet-clippy/clippy.json && clippy-sarif --input .aletha/.cache/ratchet-clippy/clippy.json --output .aletha/.cache/ratchet-clippy/clippy.sarif )",
    );
    expect(exec.run).toContain(
      "--sarif .aletha/.cache/ratchet-clippy/*.sarif --base refs/remotes/origin/main --admit-new-rules-if-changed .aletha/ratchet Cargo.toml .cargo/config.toml rust-toolchain.toml rust-toolchain .aletha/gate.json",
    );
    expect(exec.fix).toContain(`install its tool (clippy with ${step.install}) and repair`);
    // the static row runs Aletha's own rules alone
    const ratchet = runRows(dir).find((check) => check.id === "ratchet");
    expect(ratchet).toMatchObject({ run: commands.check, phase: "static" });
    expect(ratchet?.run).not.toContain("clippy");
    expect(Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files)).toContain(
      ".aletha/ratchet/clippy.toml",
    );
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const admitted = [".aletha/ratchet/clippy.toml", ...step.admission];
    expect(protectedFiles(admitted, policy.protectedPaths)).toHaveLength(5);
    expect(steps(result.out)).toContain(
      `1. Install clippy with ${step.install} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n`,
    );
    expect(read(dir, "AGENTS.md")).toContain(`  \`${commands.admit}\``);
    // without Cargo.lock the step resolves the crates as Cargo does
    const unlocked = cargoRepo();
    expect(runInit({ root: unlocked, cli: CLI, repo: "o/r", harness: "codex" }).code).toBe(0);
    const row = runRows(unlocked).find((check) => check.id === "ratchet-exec");
    expect(row?.run).toContain("( CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy --workspace ");
  });

  it("writes the phpmd preset on a composer root: the ruleset and a ratchet-exec row", () => {
    const PHPMD = LINT_PRESET_ROWS.composer;
    if (PHPMD === undefined) throw new Error("composer has no lint preset");
    const dir = composerRepo({ "composer.lock": "{}\n" });
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("created: .aletha/ratchet/phpmd.yml");
    expect(read(dir, ".aletha/ratchet/phpmd.yml")).toBe(PHPMD.config.text);
    const commands = ratchetCommands({ cli: CLI, sarifSteps: [PHPMD.step, ownRules(CLI)] });
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id)).toEqual([
      "phpunit",
      "ratchet-exec",
      ...RATCHET_ROWS,
    ]);
    const exec = runRows(dir).find((check) => check.id === "ratchet-exec");
    if (exec === undefined) throw new Error("no ratchet-exec row");
    expect(exec.run).toBe(commands.checkExec);
    expect(checkPhase(exec)).toBe("exec");
    expect(exec.run).toContain(
      '&& cd .aletha/ratchet && { GITHUB_ACTIONS=false "$root/vendor/bin/phpmd" analyze --ruleset phpmd.yml --strict --quiet --ignore-violations-on-exit --exclude "node_modules/*" --exclude "$root/vendor/*" ',
    );
    expect(exec.run).toContain(
      '--reportfile-sarif "$root/.aletha/.cache/ratchet-phpmd/phpmd.sarif" --reportfile-text "$root/.aletha/.cache/ratchet-phpmd/phpmd.txt" "$root"',
    );
    expect(exec.run).toContain(
      "--sarif .aletha/.cache/ratchet-phpmd/*.sarif --base refs/remotes/origin/main --admit-new-rules-if-changed .aletha/ratchet composer.json composer.lock .aletha/gate.json",
    );
    const install =
      "phpmd with `composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)";
    expect(exec.fix).toContain(`install its tool (${install}) and repair`);
    // the static row runs Aletha's own rules alone
    const ratchet = runRows(dir).find((check) => check.id === "ratchet");
    expect(ratchet).toMatchObject({ run: commands.check, phase: "static" });
    expect(ratchet?.run).not.toContain("phpmd");
    expect(Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files)).toContain(
      ".aletha/ratchet/phpmd.yml",
    );
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const admitted = [".aletha/ratchet/phpmd.yml", ...PHPMD.step.admission];
    expect(protectedFiles(admitted, policy.protectedPaths)).toHaveLength(3);
    expect(steps(result.out)).toContain(
      `1. Install ${install} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n`,
    );
    expect(read(dir, "AGENTS.md")).toContain(`  \`${commands.admit}\``);
  });

  it("adds the psalm step to the ratchet-exec row on a composer root with a psalm config", () => {
    const COMPOSER = LINT_PRESET_ROWS.composer;
    const psalm = COMPOSER?.also?.step;
    if (COMPOSER === undefined || psalm === undefined)
      throw new Error("composer has no psalm step");
    const dir = composerRepo({ "composer.lock": "{}\n", "psalm.xml.dist": "<psalm/>\n" });
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    // the repository's own config stays as it is; init writes the PHPMD ruleset alone
    expect(read(dir, "psalm.xml.dist")).toBe("<psalm/>\n");
    expect(readdirSync(join(dir, ".aletha/ratchet"))).toEqual(["phpmd.yml"]);
    const sarifSteps = [COMPOSER.step, psalm, ownRules(CLI)];
    const commands = ratchetCommands({ cli: CLI, sarifSteps });
    const exec = runRows(dir).find((check) => check.id === "ratchet-exec");
    if (exec === undefined) throw new Error("no ratchet-exec row");
    expect(exec.run).toBe(commands.checkExec);
    expect(checkPhase(exec)).toBe("exec");
    expect(exec.run).toContain(
      '"$status"; }; } ) && rm -rf .aletha/.cache/ratchet-psalm && mkdir -p .aletha/.cache/ratchet-psalm && ( { vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false --output-format=count --report=.aletha/.cache/ratchet-psalm/psalm.sarif || [ "$?" -eq 2 ]; } ) && ',
    );
    expect(exec.run).toContain(
      "--sarif .aletha/.cache/ratchet-phpmd/*.sarif .aletha/.cache/ratchet-psalm/*.sarif --base refs/remotes/origin/main --admit-new-rules-if-changed .aletha/ratchet composer.json composer.lock psalm.xml psalm.xml.dist .aletha/gate.json",
    );
    const installs = [
      "phpmd with `composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)",
      "psalm with `composer require --dev vimeo/psalm` (pinned in `composer.lock`)",
    ];
    expect(exec.fix).toContain(`install its tool (${installs.join("; ")}) and repair`);
    // the static row runs Aletha's own rules alone
    const ratchet = runRows(dir).find((check) => check.id === "ratchet");
    expect(ratchet).toMatchObject({ run: commands.check, phase: "static" });
    expect(ratchet?.run).not.toContain("vendor/bin/psalm");
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles(psalm.admission, policy.protectedPaths)).toHaveLength(4);
    expect(steps(result.out)).toContain(
      `1. Install ${installs.join(" and ")} (init changes no manifest), then create the baseline and commit .aletha/baseline.json:\n   ${commands.init}\n`,
    );
    expect(read(dir, "AGENTS.md")).toContain(`  \`${commands.admit}\``);
  });
});

describe("aletha init on a root that configures a tool", () => {
  it("writes the mypy row on a python root with a mypy config", () => {
    const dir = mkdtempSync(join(SCRATCH, "mypy-"));
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "app"\n');
    writeFileSync(join(dir, "uv.lock"), "version = 1\n");
    writeFileSync(join(dir, ".mypy.ini"), "[mypy]\nstrict = True\n");
    const result = runInit({
      root: dir,
      cli: "npx --yes aletha@0.0.0",
      repo: "o/r",
      harness: "codex",
    });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    expect(gate.checks.map((check) => check.id).slice(0, 3)).toEqual(["pytest", "mypy", "ratchet"]);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no run row after pytest");
    expect(row).toMatchObject({ id: "mypy", run: "uv run --no-sync mypy --no-incremental ." });
    expect(row.fix).toContain("install mypy with `uv add --dev mypy` (pinned in `uv.lock`)");
    expect(checkPhase(row)).toBe("exec");
    // the config mypy reads is one the policy init wrote protects
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles([".mypy.ini"], policy.protectedPaths)).toHaveLength(1);
  });

  it("writes the import-linter row on a python root with contracts", () => {
    const dir = mkdtempSync(join(SCRATCH, "import-linter-"));
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "app"\n');
    writeFileSync(join(dir, "poetry.lock"), "");
    const contracts = "[importlinter]\nroot_package = app\n";
    writeFileSync(join(dir, ".importlinter"), contracts);
    const result = runInit({
      root: dir,
      cli: "npx --yes aletha@0.0.0",
      repo: "o/r",
      harness: "codex",
    });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    const ids = gate.checks.map((check) => check.id).slice(0, 3);
    expect(ids).toEqual(["pytest", "import-linter", "ratchet"]);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no run row after pytest");
    const run = "poetry run lint-imports --config .importlinter --no-cache";
    expect(row).toMatchObject({ id: "import-linter", run });
    expect(row.fix).toContain("install import-linter with `poetry add --group dev import-linter`");
    expect(checkPhase(row)).toBe("exec");
    // init leaves the contracts as they were, in a file the policy it wrote protects
    expect(read(dir, ".importlinter")).toBe(contracts);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    expect(protectedFiles([".importlinter"], policy.protectedPaths)).toHaveLength(1);
  });

  it("writes the depguard row on a go root with a golangci-lint config", () => {
    const dir = mkdtempSync(join(SCRATCH, "depguard-"));
    writeFileSync(join(dir, "go.mod"), "module example.com/app\n\ngo 1.26.0\n");
    const rules =
      'version: "2"\nlinters:\n  settings:\n    depguard:\n      rules:\n        domain:\n          files: ["**/domain/**"]\n          deny:\n            - pkg: example.com/app/infra\n';
    writeFileSync(join(dir, ".golangci.yml"), rules);
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    const ids = gate.checks.map((check) => check.id).slice(0, 3);
    expect(ids).toEqual(["go-test", "depguard", "ratchet"]);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no run row after go-test");
    expect(row.run).toContain(
      "go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages",
    );
    expect(row.fix).toContain(
      "install golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`",
    );
    expect(checkPhase(row)).toBe("exec");
    // init leaves the rules as they were, in a file the policy it wrote protects
    expect(read(dir, ".golangci.yml")).toBe(rules);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const configs = [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"];
    expect(protectedFiles(configs, policy.protectedPaths)).toHaveLength(4);
  });

  it("writes the cargo-deny row on a cargo root with a deny.toml", () => {
    const policyText = '[licenses]\nallow = ["MIT", "Apache-2.0"]\n';
    const dir = cargoRepo({ "Cargo.lock": "version = 4\n", "deny.toml": policyText });
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    const ids = gate.checks.map((check) => check.id).slice(0, 3);
    expect(ids).toEqual(["cargo-test", "cargo-deny", "ratchet-exec"]);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no run row after cargo-test");
    expect(row.run).toBe("cargo deny --locked --config deny.toml check");
    expect(row.fix).toContain(
      "install cargo-deny with `cargo install --locked cargo-deny@<version>`",
    );
    expect(checkPhase(row)).toBe("exec");
    // init leaves the config as it was; it, the manifest, lockfile and Cargo's config are protected
    expect(read(dir, "deny.toml")).toBe(policyText);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const files = ["deny.toml", "Cargo.toml", "Cargo.lock", ".cargo/config.toml"];
    expect(protectedFiles(files, policy.protectedPaths)).toHaveLength(4);
  });

  it("writes the deptrac row on a composer root with layers", () => {
    const layers =
      'deptrac:\n  paths: ["./src"]\n  layers:\n    - name: Domain\n      collectors: [{ type: directory, value: src/Domain/.* }]\n  ruleset:\n    Domain: []\n';
    const dir = composerRepo({ "composer.lock": "{}\n", "deptrac.yaml": layers });
    const result = runInit({ root: dir, cli: CLI, repo: "o/r", harness: "codex" });
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const gate = parseGateConfig(JSON.parse(read(dir, ".aletha/gate.json")));
    const ids = gate.checks.map((check) => check.id).slice(0, 2);
    expect(ids).toEqual(["phpunit", "deptrac"]);
    const row = gate.checks[1];
    if (row === undefined || !("run" in row)) throw new Error("no run row after phpunit");
    expect(row.run).toBe(
      "vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress",
    );
    expect(row.fix).toContain(
      "install deptrac with `composer require --dev deptrac/deptrac` (pinned in `composer.lock`)",
    );
    expect(checkPhase(row)).toBe("exec");
    // init leaves the layers as they were; they, a baseline beside them and Composer's files are protected
    expect(read(dir, "deptrac.yaml")).toBe(layers);
    const policy = parsePolicy(JSON.parse(read(dir, ".aletha/policy.json")));
    const files = ["deptrac.yaml", "deptrac.baseline.yaml", "composer.json", "composer.lock"];
    expect(protectedFiles(files, policy.protectedPaths)).toHaveLength(4);
  });
});
