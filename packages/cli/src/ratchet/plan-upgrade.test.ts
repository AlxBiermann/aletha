import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BASE, UPGRADE_MAX_BYTES, UPGRADE_PATH, initialPolicy } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const CONFIG = "eslint.config.ratchet.mjs";
const PIN = "uv.lock";
const RUFF = ".aletha/ratchet/ruff.toml";
const POLICY = ".aletha/policy.json";
const BASELINE = ".aletha/baseline.json";
const SOURCE = "src/app.js";
const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/ratchet");
const REASON = "Pin ruff and tighten ESLint";
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.org",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.org",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();
}
function commit(cwd: string, message: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
}
function init(cwd: string, file: string, ...args: string[]) {
  const result = runCli(["ratchet", "update", "--init", "--baseline", file, ...args], {
    cwd,
    env: ENV,
  });
  expect(result.status, result.output).toBe(0);
}

/** As an owner would, create each snapshot in the checkout to which its reports belong. */
function candidate(
  options: { prepare?: (cwd: string) => void; unchanged?: boolean; unprotected?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "aletha-plan-"));
  temps.push(dir);
  const cwd = join(dir, "repo");
  const before = join(dir, "before.json");
  const first = join(dir, "static.json");
  const second = join(dir, "exec.json");
  mkdirSync(join(cwd, ".aletha/ratchet"), { recursive: true });
  mkdirSync(join(cwd, "src"));
  initScratchGit({ cwd, env: ENV, quiet: true, branch: "main" });
  const policy = initialPolicy({ repo: "example/repo" });
  policy.protectedPaths = [
    UPGRADE_PATH,
    CONFIG,
    PIN,
    ".aletha/ratchet/**",
    ".aletha/gate.json",
    "package.json",
  ].filter((path) => path !== options.unprotected);
  writeFileSync(join(cwd, POLICY), JSON.stringify(policy));
  for (const name of [
    CONFIG,
    PIN,
    RUFF,
    SOURCE,
    ".aletha/gate.json",
    ".aletha/ratchet/other.toml",
  ]) {
    writeFileSync(join(cwd, name), "old\n");
  }
  writeFileSync(join(cwd, "package.json"), "{}");
  writeFileSync(join(cwd, "tabs\tand\nlines"), "unchanged\n");
  writeFileSync(join(cwd, 'vertical\vtab, "quotes", \\u000b and é'), "also unchanged\n");
  symlinkSync(SOURCE, join(cwd, "unchanged-link"));
  writeFileSync(join(cwd, ".gitignore"), "ignored\n");
  writeFileSync(join(cwd, ".gitattributes"), `${CONFIG} filter=probe diff=probe\n`);
  init(
    cwd,
    before,
    "--eslint-json",
    join(FIXTURES, "admit-before.json"),
    "--sarif",
    join(FIXTURES, "sarif-two.json"),
  );
  copyFileSync(before, join(cwd, BASELINE));
  options.prepare?.(cwd);
  commit(cwd, "protected base");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  if (!options.unchanged) {
    writeFileSync(join(cwd, CONFIG), "throw new Error('never load this config');\n");
    writeFileSync(join(cwd, RUFF), "new config\n");
    writeFileSync(join(cwd, PIN), "new pin\n");
    writeFileSync(join(cwd, "package.json"), '{"scripts":{"install":"exit 1"}}');
    commit(cwd, "config and pin");
  }
  init(cwd, first, "--eslint-json", join(FIXTURES, "admit-after.json"));
  init(cwd, second, "--sarif", join(FIXTURES, "sarif-three.json"));
  const args = [
    "ratchet",
    "plan-upgrade",
    "--base",
    DEFAULT_BASE,
    "--before",
    before,
    "--static",
    first,
    "--exec",
    second,
    "--reason",
    REASON,
  ];
  return { cwd, args, before, first, second };
}

function refuse(cwd: string, args: string[], why: RegExp) {
  const result = runCli(args, { cwd, env: ENV });
  expect(result.status, result.output).toBe(1);
  expect(result.stderr).toMatch(why);
  expect(result.stdout).toBe("");
}

it("proposes the pinned config change deterministically, without touching files or the index", () => {
  const { cwd, args, first, second } = candidate();
  writeFileSync(join(cwd, "ignored"), "ignored");
  git(cwd, "config", "core.fsmonitor", "./should-not-run");
  git(cwd, "config", "filter.probe.clean", "touch filter-ran; cat");
  git(cwd, "config", "diff.probe.command", "touch diff-ran");
  git(cwd, "config", "diff.external", "touch external-ran");
  const config = readFileSync(join(cwd, CONFIG));
  writeFileSync(join(cwd, CONFIG), config);
  const read = (file: string) => readFileSync(join(cwd, file));
  const baseline = read(BASELINE);
  const index = read(".git/index");
  const env = {
    ...ENV,
    GIT_DIR: "/missing",
    GIT_WORK_TREE: "/missing",
    GIT_INDEX_FILE: "/missing",
    GIT_GLOB_PATHSPECS: "1",
    GIT_CONFIG: "/dev/null",
  };
  const result = runCli(args, { cwd, env });
  expect(result.status, result.output).toBe(0);
  expect(runCli(args, { cwd, env })).toEqual(result);
  expect(read(".git/index")).toEqual(index);
  expect(read(BASELINE)).toEqual(baseline);
  expect(read(CONFIG)).toEqual(config);
  expect(existsSync(join(cwd, UPGRADE_PATH))).toBe(false);
  expect(existsSync(join(cwd, "filter-ran"))).toBe(false);
  expect(
    git(cwd, "-c", "core.fsmonitor=false", "-c", "filter.probe.clean=", "status", "--porcelain"),
  ).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({
    schema: 1,
    from: git(cwd, "rev-parse", DEFAULT_BASE),
    reason: REASON,
    changes: [RUFF, CONFIG, "package.json", PIN].map((path) => ({
      path,
      blob: git(cwd, "rev-parse", `HEAD:${path}`),
    })),
    static: JSON.parse(readFileSync(first, "utf8")) as unknown,
    exec: JSON.parse(readFileSync(second, "utf8")) as unknown,
  });
  expect(result.stderr).toContain('"src/a.js": "complexity" 1 → 2; added measurements: 11');
  expect(result.stderr).toContain('"app/api.py": "ruff/C901" 0 → 1');
  expect(result.stderr).toContain("reproduce every pinned tool run");
});

describe("refuses an unsafe proposal", () => {
  it.each([SOURCE, ".aletha/gate.json", ".aletha/ratchet/other.toml", POLICY, BASELINE])(
    "blocks mixed or unsupported edit %s",
    (file) => {
      const { cwd, args } = candidate();
      writeFileSync(join(cwd, file), "edited");
      commit(cwd, "other edit");
      refuse(cwd, args, /owner-protected|not a ratchet config/);
    },
  );

  it.each(["untracked", "unstaged", "staged", "hidden"])(
    "blocks a dirty or incomplete checkout: %s",
    (kind) => {
      const { cwd, args } = candidate();
      if (kind === "hidden") git(cwd, "update-index", "--assume-unchanged", SOURCE);
      writeFileSync(join(cwd, kind === "untracked" ? "extra\nname" : SOURCE), "dirty");
      if (kind === "staged") git(cwd, "add", SOURCE);
      refuse(cwd, args, /clean/);
    },
  );

  it.each(["symlink", "mode", "addition", "deletion", "rename"])(
    "requires regular file edits, not %s",
    (kind) => {
      const { cwd, args } = candidate();
      const file = join(cwd, PIN);
      if (kind === "symlink" || kind === "deletion") rmSync(file);
      if (kind === "symlink") symlinkSync(CONFIG, file);
      if (kind === "mode") chmodSync(file, 0o755);
      if (kind === "addition") writeFileSync(join(cwd, "bun.lock"), "new");
      if (kind === "rename") renameSync(file, join(cwd, "yarn.lock"));
      commit(cwd, "change type or name");
      refuse(cwd, args, /existing regular files/);
    },
  );

  it("detects same-size unstaged work even with lax stat settings and restored mtime", () => {
    const { cwd, args } = candidate();
    const file = join(cwd, CONFIG);
    const time = new Date("2020-01-01T00:00:00Z");
    utimesSync(file, time, time);
    git(cwd, "update-index", "--refresh");
    git(cwd, "config", "core.checkStat", "minimal");
    git(cwd, "config", "core.trustctime", "false");
    const bytes = readFileSync(file);
    writeFileSync(file, bytes.fill(65));
    utimesSync(file, time, time);
    refuse(cwd, args, /clean/);
  });

  it("inspects initialized submodules without running their filters or hiding dirty files", () => {
    const { cwd, args } = candidate({
      prepare(root) {
        const sub = join(root, "sub");
        initScratchGit({ cwd: root, target: sub, env: ENV, quiet: true });
        writeFileSync(join(sub, ".gitattributes"), "a filter=local\n");
        writeFileSync(join(sub, "a"), "original\n");
        commit(sub, "submodule");
      },
    });
    const sub = join(cwd, "sub");
    git(cwd, "config", "diff.ignoreSubmodules", "all");
    git(sub, "config", "status.showUntrackedFiles", "no");
    git(sub, "config", "filter.local.clean", "touch .git/filter-ran; cat");
    const file = join(sub, "a");
    const time = new Date("2020-01-01T00:00:00Z");
    utimesSync(file, time, time);
    const result = runCli(args, { cwd, env: ENV });
    expect(result.status, result.output).toBe(0);
    expect(existsSync(join(sub, ".git/filter-ran"))).toBe(false);
    writeFileSync(join(sub, "untracked"), "new\n");
    refuse(cwd, args, /clean/);
    rmSync(join(sub, "untracked"));
    git(sub, "update-index", "--assume-unchanged", "a");
    writeFileSync(file, "dirty\n");
    refuse(cwd, args, /clean/);
  });

  it("does not hide ignored submodule changes", () => {
    const { cwd, args } = candidate();
    const head = git(cwd, "rev-parse", "HEAD");
    mkdirSync(join(cwd, "sub"));
    git(cwd, "update-index", "--add", "--cacheinfo", `160000,${head},sub`);
    git(cwd, "commit", "-qm", "submodule");
    git(cwd, "config", "diff.ignoreSubmodules", "all");
    refuse(cwd, args, /existing regular files/);
  });

  it.each([UPGRADE_PATH, CONFIG])(
    "requires explicit owner protection of %s at the base",
    (unprotected) => {
      const { cwd, args } = candidate({ unprotected });
      refuse(cwd, args, /must be owner-protected/);
    },
  );

  it("requires a config delta and the root working directory", () => {
    const { cwd, args } = candidate({ unchanged: true });
    refuse(cwd, args, /no config or pin edits/);
    refuse(join(cwd, "src"), args, /repository root/);
  });

  it("rejects missing and stale base refs even if a tag shadows the missing ref", () => {
    const { cwd, args } = candidate();
    git(cwd, "update-ref", `refs/tags/${DEFAULT_BASE}`, DEFAULT_BASE);
    git(cwd, "update-ref", "-d", DEFAULT_BASE);
    refuse(cwd, args, /show-ref/);
    const ahead = git(cwd, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "ahead");
    git(cwd, "update-ref", DEFAULT_BASE, ahead);
    refuse(cwd, args, /is-ancestor/);
    refuse(
      cwd,
      args.map((arg) => (arg === DEFAULT_BASE ? "HEAD" : arg)),
      /use --base/,
    );
  });

  it("requires the real base policy, not one added in the candidate", () => {
    const { cwd, args } = candidate({ unprotected: CONFIG });
    const policy = initialPolicy({ repo: "example/repo" });
    policy.protectedPaths.push(UPGRADE_PATH);
    writeFileSync(join(cwd, POLICY), JSON.stringify(policy));
    commit(cwd, "protect config only on branch");
    refuse(cwd, args, /owner-protected/);
  });

  it.each([BASELINE, POLICY])("refuses a symlink at %s on the base", (path) => {
    const { cwd, args } = candidate({
      prepare(root) {
        renameSync(join(root, path), join(root, "actual"));
        symlinkSync("../actual", join(root, path));
      },
    });
    refuse(cwd, args, /not a regular file/);
  });

  it("rejects a previous proposal or ambiguous spelling", () => {
    for (const path of [UPGRADE_PATH, UPGRADE_PATH.toUpperCase().replace(".ALETHA", ".aletha")]) {
      const { cwd, args } = candidate({
        prepare(root) {
          writeFileSync(join(root, path), "{}");
        },
      });
      refuse(cwd, args, /already exists|ambiguous paths/);
    }
  });

  it("refuses stale, malformed, missing, aliased or oversized snapshots, not a document", () => {
    const { cwd, args, before, first, second } = candidate();
    const baseline = readFileSync(join(cwd, BASELINE));
    refuse(
      cwd,
      args.map((arg) => (arg === second ? first : arg)),
      /fresh snapshot/,
    );
    writeFileSync(before, '{"schema":2,"counts":{},"values":{}}');
    refuse(cwd, args, /--before differs/);
    writeFileSync(before, baseline);
    writeFileSync(second, "{");
    refuse(cwd, args, /JSON/);
    truncateSync(second, UPGRADE_MAX_BYTES + 1);
    refuse(cwd, args, /at most/);
    rmSync(second);
    refuse(cwd, args, /ENOENT/);
  });

  it("refuses duplicate options and no phase", () => {
    const { cwd, args } = candidate();
    for (const flag of ["--base", "--before", "--reason", "--static", "--exec"]) {
      refuse(cwd, [...args, `${flag}=again`], /duplicate option/);
    }
    refuse(cwd, [...args.slice(0, 6), "--reason", REASON], /at least one phase/);
  });
});
