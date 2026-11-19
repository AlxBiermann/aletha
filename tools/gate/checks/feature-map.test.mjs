import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKS } from "../run.mjs";
import { BASE_REF } from "../../lib/bundle.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { BUNDLE } from "../../promote.mjs";
import { drift, lint } from "./feature-map.mjs";

const MAP_DIR = ".agents/skills/verify-probe/features";
// A real map of this repo, so the fixtures follow the format the CLI actually accepts.
const REAL_MAP = readFileSync(
  join(ROOT, ".agents/skills/verify-trellis/features/map-lint.md"),
  "utf8",
);
const check = (id) => CHECKS.find((c) => c.id === id);

let dirs = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "trellis-feature-map-"));
  dirs.push(dir);
  return dir;
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(root, ...args) {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  execFileSync(
    "git",
    [...identity, "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    {
      cwd: root,
      stdio: "pipe",
    },
  );
}

/** A repo whose one map covers `src/**`, with `origin/main` at the first commit. */
function repoWithMap() {
  const root = tempDir();
  git(root, "init", "-q", "-b", "agent/1-probe");
  write(
    root,
    `${MAP_DIR}/probe.md`,
    REAL_MAP.replace(/^covers:\n(?: {2}- .*\n)+/m, 'covers:\n  - "src/**"\n'),
  );
  write(root, "src/a.ts", "export const a = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

describe("feature-map (Stage 1, promoted bundle)", () => {
  it("is a static check, and the repo's own feature maps pass", () => {
    expect(check("feature-map").phase).toBe("static");
    expect(check("feature-map").run({ root: ROOT, env: {} })).toEqual({ status: "pass" });
  });

  it("is red for a map without its Gotchas section and names file and section", () => {
    const root = tempDir();
    write(root, `${MAP_DIR}/probe.md`, REAL_MAP.replace(/^## Gotchas[\s\S]*$/m, ""));
    const result = check("feature-map").run({ root, env: {} });
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/probe\.md:\d+ missing section "## Gotchas"/);
  });

  it("is red for a tree without any feature map, so it cannot pass by finding nothing", () => {
    const result = check("feature-map").run({ root: tempDir(), env: {} });
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/no feature-map files/);
  });

  it("is red when the judging checkout has no bundle", () => {
    const tools = tempDir();
    const result = lint(ROOT, tools);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${join(tools, BUNDLE)} not found; run \`pnpm promote\``);
  });

  it("is red when the bundle exits 0 without its result line", () => {
    const tools = tempDir();
    write(tools, BUNDLE, "process.exit(0);\n");
    const result = lint(ROOT, tools);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/exited 0 without its result line/);
  });
});

describe("map-drift (Stage 1, promoted bundle)", () => {
  it("is a static check and green when nothing covered changed since origin/main", () => {
    expect(check("map-drift").phase).toBe("static");
    expect(check("map-drift").run({ root: repoWithMap(), env: {} })).toEqual({ status: "pass" });
  });

  it("is red when a covered file changed and its map did not, and names both", () => {
    const root = repoWithMap();
    appendFileSync(join(root, "src/a.ts"), "export const b = 2;\n");
    git(root, "commit", "-q", "-am", "change covered file");
    const result = check("map-drift").run({ root, env: {} });
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${MAP_DIR}/probe.md: covered files changed since ${BASE_REF}`);
    expect(result.output).toContain("  src/a.ts");
  });

  it("is not fooled by a tag named origin/main at HEAD", () => {
    const root = repoWithMap();
    appendFileSync(join(root, "src/a.ts"), "export const b = 2;\n");
    git(root, "commit", "-q", "-am", "change covered file");
    git(root, "tag", "origin/main", "HEAD");
    expect(BASE_REF).toBe("refs/remotes/origin/main");
    expect(drift(root).status).toBe("fail");
  });

  it("is red for a repo without feature maps, so it cannot pass by finding nothing", () => {
    const root = tempDir();
    git(root, "init", "-q", "-b", "agent/1-probe");
    write(root, "src/a.ts", "export const a = 1;\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "base");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    const result = drift(root);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/map drift ok: 0 map file\(s\)[\s\S]*without its result line/);
  });

  it("is green again once the map changes with the covered file", () => {
    const root = repoWithMap();
    appendFileSync(join(root, "src/a.ts"), "export const b = 2;\n");
    appendFileSync(join(root, MAP_DIR, "probe.md"), "- Driven again after the change.\n");
    git(root, "commit", "-q", "-am", "change covered file and map");
    expect(drift(root)).toEqual({ status: "pass" });
  });

  it("is red without the base ref instead of comparing against nothing", () => {
    const root = repoWithMap();
    git(root, "update-ref", "-d", "refs/remotes/origin/main");
    const result = drift(root);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/map drift: `git diff .*origin\/main\.\.\.HEAD.*` failed/);
  });
});
