import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { BASE_REF } from "./bundle.mjs";
import { POLICY_FILE } from "./policy.mjs";
import { ROOT } from "./sh.mjs";
import {
  addedAt,
  branchPattern,
  changedFiles,
  currentBranch,
  issueFromBranch,
  ticketBranch,
  topLevelNames,
} from "./git.mjs";

function initRepo(cwd, branch = "main", env = process.env) {
  initScratchGit({ cwd, env, quiet: true, branch });
}

describe("issueFromBranch", () => {
  it("reads the issue number from agent/<N>-<slug>", () => {
    expect(issueFromBranch("agent/42-add-readme", "agent/")).toBe(42);
  });

  it("returns null for other branches", () => {
    expect(issueFromBranch("main", "agent/")).toBeNull();
    expect(issueFromBranch("agent/readme", "agent/")).toBeNull();
    expect(issueFromBranch("feature/agent/42-x", "agent/")).toBeNull();
  });
});

describe("issueFromBranch with a branch prefix", () => {
  it("reads N after the given prefix only", () => {
    expect(issueFromBranch("bot/12-x", "bot/")).toBe(12);
    expect(issueFromBranch("agent/12-x", "bot/")).toBeNull();
  });

  it("matches the prefix literally, not as a regular expression", () => {
    expect(issueFromBranch("a.b/3-x", "a.b/")).toBe(3);
    expect(issueFromBranch("axb/3-x", "a.b/")).toBeNull();
    expect(issueFromBranch("(x)+/4-y", "(x)+/")).toBe(4);
  });

  it("refuses a missing or empty prefix instead of matching every branch", () => {
    expect(() => issueFromBranch("agent/12-x")).toThrow(/branchPrefix/);
    expect(() => issueFromBranch("12-x", "")).toThrow(/branchPrefix/);
  });

  it("builds the message pattern from the prefix", () => {
    expect(branchPattern("bot/")).toBe("bot/<N>-…");
  });
});

describe("ticketBranch with a branch prefix from the policy", () => {
  let repo;
  let policyRoot;
  const writePolicy = (edit) => {
    const policy = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    edit(policy);
    writeFileSync(join(policyRoot, POLICY_FILE), JSON.stringify(policy));
  };

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "aletha-ticket-branch-"));
    initRepo(repo, "bot/12-probe");
    policyRoot = mkdtempSync(join(tmpdir(), "aletha-ticket-policy-"));
    mkdirSync(join(policyRoot, ".aletha"));
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(policyRoot, { recursive: true, force: true });
  });

  it("reads the branch of root with the prefix of the policy under policyRoot", () => {
    writePolicy((p) => (p.branchPrefix = "bot/"));
    expect(ticketBranch({ root: repo, env: {}, policyRoot })).toEqual({
      branch: "bot/12-probe",
      prefix: "bot/",
      issue: 12,
    });
    writePolicy((p) => (p.branchPrefix = "agent/"));
    expect(ticketBranch({ root: repo, env: {}, policyRoot }).issue).toBeNull();
  });

  it("throws the policy error when the policy has no branch prefix", () => {
    writePolicy((p) => delete p.branchPrefix);
    expect(() => ticketBranch({ root: repo, env: {}, policyRoot })).toThrow(
      '.aletha/policy.json: "branchPrefix" is missing',
    );
  });
});

describe("currentBranch", () => {
  let root;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "aletha-git-"));
    initRepo(root, "agent/5-probe");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the branch of the given root", () => {
    expect(currentBranch(root, {})).toBe("agent/5-probe");
  });

  it("ignores GITHUB_HEAD_REF outside GitHub Actions", () => {
    expect(currentBranch(root, { GITHUB_HEAD_REF: "main" })).toBe("agent/5-probe");
    expect(currentBranch(root, { GITHUB_ACTIONS: "false", GITHUB_HEAD_REF: "main" })).toBe(
      "agent/5-probe",
    );
  });

  it("honours GITHUB_HEAD_REF when GITHUB_ACTIONS=true", () => {
    expect(currentBranch(root, { GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "main" })).toBe("main");
  });
});

describe("changedFiles", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "aletha-changed-"));
    initRepo(root);
    writeFileSync(join(root, "kept.txt"), "a\n");
    writeFileSync(join(root, "edited.txt"), "a\n");
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "base",
    );
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "agent/5-probe");
    writeFileSync(join(root, "edited.txt"), "b\n");
    writeFileSync(join(root, "new.txt"), "c\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lists the changes of the checkout at root, not of the cwd", () => {
    expect(changedFiles("origin/main", root)).toEqual(["edited.txt", "new.txt"]);
  });

  // Root ignores directory permissions, so git would not warn there.
  it.skipIf(process.getuid?.() === 0)("never parses git warnings on stderr as paths", () => {
    const xdg = mkdtempSync(join(tmpdir(), "aletha-xdg-"));
    const saved = process.env.XDG_CONFIG_HOME;
    try {
      mkdirSync(join(xdg, "git"), { mode: 0o000 });
      process.env.XDG_CONFIG_HOME = xdg;
      const probe = spawnSync("git", ["ls-files", "-o", "--exclude-standard"], {
        cwd: root,
        encoding: "utf8",
      });
      expect(probe.stderr).toMatch(/^warning: unable to access/);
      expect(changedFiles("origin/main", root)).toEqual(["edited.txt", "new.txt"]);
      expect(currentBranch(root, {})).toBe("agent/5-probe");
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
      chmodSync(join(xdg, "git"), 0o755);
      rmSync(xdg, { recursive: true, force: true });
    }
  });

  it("throws when the base ref is missing in root", () => {
    expect(() => changedFiles("origin/nope", root)).toThrow(
      /git merge-base origin\/nope HEAD failed/,
    );
  });
});

describe("changedFiles by the full ref", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "aletha-full-ref-"));
    initRepo(root);
    writeFileSync(join(root, "kept.txt"), "a\n");
    git("add", "-A");
    git(...identity, "commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "agent/5-probe");
    writeFileSync(join(root, "committed.txt"), "b\n");
    git("add", "-A");
    git(...identity, "commit", "-qm", "branch");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("defaults to BASE_REF, the full ref refs/remotes/origin/main", () => {
    expect(BASE_REF).toBe("refs/remotes/origin/main");
    const source = readFileSync(join(ROOT, "tools/lib/git.mjs"), "utf8");
    expect(source).toContain(`const BASE_BRANCH = "${BASE_REF}";`);
    expect(changedFiles(undefined, root)).toEqual(changedFiles(BASE_REF, root));
    expect(changedFiles(undefined, root)).toEqual(["committed.txt"]);
  });

  it.each([
    ["a tag", ["tag", "origin/main", "HEAD"], ["tag", "-d", "origin/main"]],
    ["a branch", ["branch", "origin/main", "HEAD"], ["branch", "-D", "origin/main"]],
  ])("does not let %s named origin/main at HEAD empty the diff", (_, plant, remove) => {
    git(...plant);
    try {
      expect(changedFiles(undefined, root)).toEqual(["committed.txt"]);
    } finally {
      git(...remove);
    }
  });
});

describe("changedFiles and currentBranch: renamed files and a detached head", () => {
  const roots = [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const gitIn = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env });

  /** A repo whose `files` are committed on main (= origin/main), checked out on agent/5-probe. */
  function branchRepo(files) {
    const root = mkdtempSync(join(tmpdir(), "aletha-renamed-"));
    roots.push(root);
    initRepo(root, "main", env);
    for (const file of files) writeFileSync(join(root, file), "same\n");
    gitIn(root, "add", "-A");
    gitIn(root, ...identity, "commit", "-qm", "base");
    gitIn(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    gitIn(root, "checkout", "-qb", "agent/5-probe");
    return root;
  }

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it("lists both sides of a renamed file: committed, staged and in the work tree", () => {
    // Same content under each pair of names, so git would see renames if it looked for them.
    const root = branchRepo(["c-old.txt", "s-old.txt", "w-old.txt"]);
    gitIn(root, "mv", "c-old.txt", "c-new.txt");
    gitIn(root, ...identity, "commit", "-qm", "committed rename");
    gitIn(root, "mv", "s-old.txt", "s-new.txt");
    renameSync(join(root, "w-old.txt"), join(root, "w-new.txt"));
    expect(changedFiles(BASE_REF, root)).toEqual([
      "c-new.txt",
      "c-old.txt",
      "s-new.txt",
      "s-old.txt",
      "w-new.txt",
      "w-old.txt",
    ]);
  });

  it("returns HEAD on a detached head", () => {
    const root = branchRepo(["a.txt"]);
    gitIn(root, "checkout", "-q", "--detach");
    expect(currentBranch(root, {})).toBe("HEAD");
  });
});

describe("addedAt (Scope transition)", () => {
  let root;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
  const git = (args, date) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: date ? { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : env,
    });
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const commit = (message, date) => git([...identity, "commit", "-qm", message], date);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "aletha-added-"));
    initRepo(root, "main", env);
    writeFileSync(join(root, "base.txt"), "a\n");
    git(["add", "-A"]);
    commit("base", "2026-11-01T08:00:00Z");
    mkdirSync(join(root, "tools"));
    writeFileSync(join(root, "tools", "scope.mjs"), "x\n");
    git(["add", "-A"]);
    commit("add scope", "2026-11-23T10:00:00Z");
    git(["rm", "-q", "tools/scope.mjs"]);
    commit("drop scope", "2026-11-24T10:00:00Z");
    mkdirSync(join(root, "tools"), { recursive: true });
    writeFileSync(join(root, "tools", "scope.mjs"), "y\n");
    git(["add", "-A"]);
    commit("re-add scope", "2026-11-25T10:00:00Z");
    git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(["update-ref", "refs/remotes/origin/old", "HEAD~3"]);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns the committer date of the oldest commit on the ref that added the path", () => {
    const date = addedAt("tools/scope.mjs", "refs/remotes/origin/main", root);
    expect(Date.parse(date)).toBe(Date.parse("2026-11-23T10:00:00Z"));
  });

  it("returns null when no commit on the ref added the path", () => {
    expect(addedAt("tools/scope.mjs", "refs/remotes/origin/old", root)).toBeNull();
    expect(addedAt("tools/none.mjs", "refs/remotes/origin/main", root)).toBeNull();
  });

  it("returns null for an unknown ref", () => {
    expect(addedAt("tools/scope.mjs", "refs/remotes/origin/nope", root)).toBeNull();
  });
});

describe("topLevelNames (Scope second-path check)", () => {
  it("names what HEAD tracks at the root, never untracked or ignored folders", () => {
    const root = mkdtempSync(join(tmpdir(), "aletha-top-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env });
    try {
      initRepo(root, "main", env);
      mkdirSync(join(root, "tools"));
      writeFileSync(join(root, "tools", "a.mjs"), "x\n");
      writeFileSync(join(root, ".gitignore"), "node_modules/\n");
      git("add", "-A");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "base",
      );
      mkdirSync(join(root, "node_modules"));
      writeFileSync(join(root, "node_modules", "m.js"), "x\n");
      mkdirSync(join(root, "scratch"));
      writeFileSync(join(root, "scratch", "s.txt"), "x\n");
      expect([...topLevelNames(root)].sort()).toEqual([".gitignore", "tools"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
