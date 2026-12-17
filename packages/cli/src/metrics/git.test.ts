import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const METRICS = pathToFileURL(join(REPO_ROOT, "packages/cli/src/metrics/index.ts")).href;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Environment for git and the readers: no inherited `GIT_*`, no user or system git config, a
 * fixed identity, and no repository discovery above the temp dirs.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
  GIT_AUTHOR_DATE: "2026-11-01T10:00:00Z",
  GIT_COMMITTER_DATE: "2026-11-01T10:00:00Z",
};

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir: string, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

/**
 * A repository whose first commit holds two regular files (one executable), a file in a folder
 * with a blank in its name, a symlink to a folder, a symlink to a file and a submodule entry.
 * Returns the directory and that commit.
 */
function tree(): { dir: string; sha: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-tree-")));
  temps.push(dir);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  write(dir, "README.md", "widgets\n");
  write(dir, "bin/run.sh", "#!/bin/sh\n");
  write(dir, ".agents/skills/verify app/app.mjs", "export {};\n");
  symlinkSync("../.agents/skills", join(dir, "bin/skills"));
  symlinkSync("README.md", join(dir, "LINK.md"));
  git(dir, ["add", "-A"]);
  git(dir, ["update-index", "--chmod=+x", "bin/run.sh"]);
  git(dir, ["commit", "-q", "-m", "root"]);
  const root = git(dir, ["rev-parse", "HEAD"]);
  git(dir, ["update-index", "--add", "--cacheinfo", `160000,${root},vendor/sub`]);
  git(dir, ["commit", "-q", "-m", "files"]);
  return { dir, sha: git(dir, ["rev-parse", "HEAD"]) };
}

interface Read {
  readonly files: { path: string; oid: string; size: number }[];
  readonly texts: Record<string, string>;
}

const WIDE = { fileBytes: 1024, totalBytes: 4096, files: 100 };

/**
 * `readTreeFiles(sha)` and `readTreeTexts(files, paths, cwd, bounds)` as the metrics module's
 * entry exports them, called in a child with `ENV`, in `cwd`.
 */
function read(cwd: string, sha: string, paths: readonly string[], bounds = WIDE): Read {
  const script = `import { readTreeFiles, readTreeTexts } from ${JSON.stringify(METRICS)};
const files = readTreeFiles(${JSON.stringify(sha)}, process.cwd());
const texts = readTreeTexts(files, ${JSON.stringify(paths)}, process.cwd(), ${JSON.stringify(bounds)});
process.stdout.write(JSON.stringify({ files, texts }));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as Read;
}

describe("readTreeFiles", () => {
  it("lists the regular files of the commit with their size, and no symlink and no submodule entry", () => {
    const { dir, sha } = tree();
    const { files } = read(dir, sha, []);
    expect(files.map(({ path, size }) => `${path} ${String(size)}`)).toEqual([
      ".agents/skills/verify app/app.mjs 11",
      "README.md 8",
      "bin/run.sh 10",
    ]);
    expect(files.every(({ oid }) => /^[0-9a-f]{40,64}$/u.test(oid))).toBe(true);
    expect(git(dir, ["ls-tree", "-r", "--name-only", sha]).split("\n")).toEqual([
      ".agents/skills/verify app/app.mjs",
      "LINK.md",
      "README.md",
      "bin/run.sh",
      "bin/skills",
      "vendor/sub",
    ]);
  });

  it("lists the commit it is given, whatever the working directory and a later commit hold", () => {
    const { dir, sha } = tree();
    rmSync(join(dir, "README.md"));
    write(dir, "new.txt", "new\n");
    expect(read(dir, sha, []).files.map(({ path }) => path)).toEqual([
      ".agents/skills/verify app/app.mjs",
      "README.md",
      "bin/run.sh",
    ]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "later"]);
    expect(read(dir, "HEAD", []).files.map(({ path }) => path)).toEqual([
      ".agents/skills/verify app/app.mjs",
      "bin/run.sh",
      "new.txt",
    ]);
    expect(read(join(dir, "bin"), sha, []).files).toHaveLength(3);
  });
});

describe("readTreeTexts", () => {
  it("reads the text of the commit's blob, not of the file in the working directory", () => {
    const { dir, sha } = tree();
    write(dir, "README.md", "changed and not committed\n");
    rmSync(join(dir, "bin/run.sh"));
    expect(read(dir, sha, ["README.md", "bin/run.sh"]).texts).toEqual({
      "README.md": "widgets\n",
      "bin/run.sh": "#!/bin/sh\n",
    });
  });

  it("gives no text for a path the commit lacks, a symlink and a submodule entry", () => {
    const { dir, sha } = tree();
    write(dir, "only-here.txt", "in the working directory\n");
    const paths = ["only-here.txt", "LINK.md", "bin/skills", "vendor/sub", "missing.md"];
    expect(read(dir, sha, [...paths, "README.md"]).texts).toEqual({ "README.md": "widgets\n" });
  });

  it("gives no text for a blob above the size bound and reads one of exactly the bound", () => {
    const { dir, sha } = tree();
    const paths = ["README.md", "bin/run.sh"];
    expect(read(dir, sha, paths, { ...WIDE, fileBytes: 8 }).texts).toEqual({
      "README.md": "widgets\n",
    });
    expect(read(dir, sha, paths, { ...WIDE, fileBytes: 7 }).texts).toEqual({});
  });

  it("reads no more files and no more bytes in all than its bounds, in the order of the paths", () => {
    const { dir, sha } = tree();
    const app = ".agents/skills/verify app/app.mjs";
    const paths = ["bin/run.sh", "README.md", app];
    expect(read(dir, sha, paths, { ...WIDE, files: 1 }).texts).toEqual({
      "bin/run.sh": "#!/bin/sh\n",
    });
    expect(read(dir, sha, paths, { ...WIDE, files: 0 }).texts).toEqual({});
    // 10 + 8 bytes fit into 18; the 11 of app.mjs do not, also when a smaller file follows it.
    expect(
      read(dir, sha, ["bin/run.sh", app, "README.md"], { ...WIDE, totalBytes: 18 }).texts,
    ).toEqual({ "bin/run.sh": "#!/bin/sh\n", "README.md": "widgets\n" });
    expect(Object.keys(read(dir, sha, paths, { ...WIDE, totalBytes: 29 }).texts)).toHaveLength(3);
  });

  it("gives no text for a blob git cannot read, and counts the try against the bound of files", () => {
    const { dir, sha } = tree();
    // README.md's loose object loses the end of its zlib stream: the header (`blob 8`) still
    // unpacks, so `git ls-tree -l` lists the file with its size, and `git cat-file blob` fails.
    const oid = git(dir, ["rev-parse", `${sha}:README.md`]);
    const object = join(dir, ".git/objects", oid.slice(0, 2), oid.slice(2));
    const stream = readFileSync(object);
    chmodSync(object, 0o644);
    writeFileSync(object, stream.subarray(0, stream.length - 6));
    const paths = ["README.md", "bin/run.sh"];
    expect(read(dir, sha, [], WIDE).files.map(({ path }) => path)).toContain("README.md");
    expect(read(dir, sha, paths, WIDE).texts).toEqual({ "bin/run.sh": "#!/bin/sh\n" });
    expect(read(dir, sha, paths, { ...WIDE, files: 1 }).texts).toEqual({});
  });

  it("runs no program the repository's config names", () => {
    const { dir, sha } = tree();
    const marker = join(dir, ".git/ran");
    const script = join(dir, ".git/probe.sh");
    writeFileSync(script, `#!/bin/sh\necho "$0 $*" >> '${marker}'\nexit 1\n`);
    chmodSync(script, 0o755);
    for (const [key, value] of [
      ["core.fsmonitor", script],
      ["diff.probe.textconv", script],
      ["filter.probe.smudge", script],
      ["filter.probe.clean", script],
      ["filter.probe.required", "true"],
      ["core.attributesFile", join(dir, ".git/probe-attributes")],
    ] as const) {
      git(dir, ["config", key, value]);
    }
    writeFileSync(join(dir, ".git/probe-attributes"), "* diff=probe filter=probe\n");
    const { files, texts } = read(dir, sha, ["README.md"]);
    expect(files).toHaveLength(3);
    expect(texts).toEqual({ "README.md": "widgets\n" });
    expect(existsSync(marker)).toBe(false);
  });

  it("keeps a file's bytes as text: CRLF and a BOM stay, bytes that are no UTF-8 become U+FFFD", () => {
    const { dir } = tree();
    write(dir, "crlf.txt", "\ufeffone\r\ntwo\r\n");
    write(dir, "latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "texts"]);
    expect(read(dir, "HEAD", ["crlf.txt", "latin1.txt"]).texts).toEqual({
      "crlf.txt": "\ufeffone\r\ntwo\r\n",
      "latin1.txt": "caf\ufffd\n",
    });
  });
});
