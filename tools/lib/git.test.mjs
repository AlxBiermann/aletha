import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { changedFiles, currentBranch, issueFromBranch } from "./git.mjs";

describe("issueFromBranch", () => {
  it("reads the issue number from agent/<N>-<slug>", () => {
    expect(issueFromBranch("agent/42-add-readme")).toBe(42);
  });

  it("returns null for other branches", () => {
    expect(issueFromBranch("main")).toBeNull();
    expect(issueFromBranch("agent/readme")).toBeNull();
    expect(issueFromBranch("feature/agent/42-x")).toBeNull();
  });
});

describe("currentBranch", () => {
  let root;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "trellis-git-"));
    execFileSync("git", ["init", "-q", "-b", "agent/5-probe"], { cwd: root });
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
    root = mkdtempSync(join(tmpdir(), "trellis-changed-"));
    git("init", "-q", "-b", "main");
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

  it("throws when the base ref is missing in root", () => {
    expect(() => changedFiles("origin/nope", root)).toThrow(
      /git merge-base origin\/nope HEAD failed/,
    );
  });
});
