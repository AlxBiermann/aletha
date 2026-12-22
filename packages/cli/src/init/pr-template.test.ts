import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readInstalled, renderPullRequestTemplate } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const PATH = ".github/pull_request_template.md";
const TEXT = renderPullRequestTemplate({ cli: "npx aletha" });
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-pr-template-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:GIT_|ALETHA_)/.test(key)),
  ),
  ALETHA_HOME: join(SCRATCH, "aletha-home"),
  HOME: join(SCRATCH, "home"),
};

/** A fresh npm repository with `files`. */
function repo(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  for (const [path, text] of Object.entries({ "package.json": '{"name":"app"}', ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function aletha(dir: string, ...args: string[]): string {
  const { status, output } = runCli(args, { cwd: dir, env: ENV });
  expect(status, output).toBe(0);
  return output;
}
const init = (dir: string) => aletha(dir, "init", "--repo", "acme/x", "--harness", "claude");
const read = (dir: string, path = PATH) => readFileSync(join(dir, path), "utf8");
const recorded = (dir: string) =>
  Object.keys(readInstalled(read(dir, ".aletha/installed.json")).files);

describe("the pull-request template of aletha init", () => {
  it("creates it once, records it, and keeps it on the next run without a word", () => {
    const dir = repo();
    expect(init(dir)).toContain(`created: ${PATH}\n`);
    expect(read(dir)).toBe(TEXT);
    expect(recorded(dir)).toContain(PATH);
    const again = init(dir);
    expect(again).toContain(`kept: ${PATH}\n`);
    expect(again).not.toContain("was not touched");
  });

  it.each([
    "pull_request_template.md",
    "PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/pull_request_template.md",
    "PULL_REQUEST_TEMPLATE/feature.md",
    ".github/PULL_REQUEST_TEMPLATE/feature.md",
  ])("keeps an existing template untouched with one next step: %s", (path) => {
    const dir = repo({ [path]: "ours\n" });
    const place = path.replace("/feature.md", "");
    const out = init(dir);
    expect(out).toContain(`kept: ${place}\n`);
    expect(out.match(/is yours and was not touched\. Have it ask for the proofs/g)).toHaveLength(1);
    expect(out).toContain("   npx aletha evidence summary\n");
    expect(read(dir, path)).toBe("ours\n");
    expect(recorded(dir)).not.toContain(PATH);
    aletha(dir, "update");
    expect(read(dir, path)).toBe("ours\n");
    const found = (readdirSync(dir, { recursive: true }) as string[]).filter((name) =>
      /pull_request_template(?:\.md)?$/i.test(name),
    );
    expect(found).toEqual([place]);
  });

  it("aletha update creates it in a repository set up before, and replaces an unchanged old one", () => {
    const dir = repo();
    init(dir);
    rmSync(join(dir, PATH));
    const manifest = JSON.parse(read(dir, ".aletha/installed.json")) as { files: object };
    Reflect.deleteProperty(manifest.files, PATH);
    writeFileSync(join(dir, ".aletha/installed.json"), JSON.stringify(manifest));
    expect(aletha(dir, "update")).toContain(`created: ${PATH}\n`);
    expect(read(dir)).toBe(TEXT);
    writeFileSync(join(dir, PATH), `${TEXT}ours\n`);
    aletha(dir, "update");
    expect(read(dir)).toBe(`${TEXT}ours\n`);
  });

  it("writes none on GitLab, which does not read it", () => {
    const dir = repo({ ".gitlab-ci.yml": "" });
    expect(init(dir)).not.toContain(PATH);
    expect(existsSync(join(dir, PATH))).toBe(false);
    expect(aletha(dir, "update", "--check")).toContain("update: nothing is behind");
  });

  it("local mode writes none, in the work tree or in the local folder", () => {
    const dir = repo();
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
    const identity = ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid"];
    spawnSync("git", [...identity, "commit", "-q", "--allow-empty", "-m", "base"], {
      cwd: dir,
      env: ENV,
    });
    aletha(dir, "init", "--local", "--base", "refs/heads/main");
    const local = aletha(dir, "local", "path").trim();
    expect(existsSync(join(local, ".aletha/gate.json"))).toBe(true);
    for (const root of [dir, local]) expect(existsSync(join(root, ".github"))).toBe(false);
  });
});
