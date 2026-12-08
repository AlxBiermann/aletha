import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { afterAll, describe, expect, it } from "vitest";
import { applyPlan } from "./apply.ts";
import { runInit } from "./run.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-refusals-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const MANIFEST = JSON.stringify({ name: "app", dependencies: { electron: "40.0.0" } });
const ALL = "claude,codex,cursor,omp";

/** A fresh folder with a `package.json` and `files` (path to text). */
function repo(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  for (const [path, text] of Object.entries({ "package.json": MANIFEST, ...files })) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** A fresh folder outside every repository of these tests: where no run may write. */
function outside(): string {
  return mkdtempSync(join(SCRATCH, "outside-"));
}

/** Every path below `dir` with its file's text or its link's target. */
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

/** Runs `init` with every harness and expects it refused with nothing written anywhere. */
function refusedRun(dir: string, others: readonly string[] = []): readonly string[] {
  const before = [dir, ...others].map(tree);
  const result = runInit({ root: dir, repo: "acme/shop", harness: ALL });
  expect(result.code).toBe(1);
  expect([dir, ...others].map(tree)).toEqual(before);
  expect(result.out).toHaveLength(6);
  expect(result.err.at(-1)).toBe("init: nothing was written");
  return result.err.slice(0, -1);
}

describe("aletha init: one refusal leaves everything unwritten", () => {
  it("prints every refusal with its file and fix", () => {
    const dir = repo({
      ".cursor/hooks.json": "[]",
      ".aletha/policy.json": '{"schema":1}',
      ".aletha/gate.json": "{ not json",
    });
    const lines = refusedRun(dir);
    expect(lines[0]).toBe(
      "init: .cursor/hooks.json: holds an array, not a JSON object; make it an object such as {} or delete it, then run again",
    );
    expect(
      lines.filter((line) => line.startsWith("init: .aletha/policy.json: ")).length,
    ).toBeGreaterThan(1);
    expect(lines).toContain(
      "init: .aletha/policy.json: protectedPaths: Invalid input: expected array, received undefined; correct the file (`npx aletha policy check` names each key) or move it away, then run again",
    );
    expect(lines.at(-1)).toMatch(
      /^init: \.aletha\/gate\.json: is not JSON \(.+\); correct the file or move it away, then run again$/,
    );
  });

  it.each([
    [".aletha/gate.json", '{"schema":1,"checks":[]}', /^init: \.aletha\/gate\.json: checks: /],
    [
      ".claude/settings.json",
      '{"hooks":[]}',
      /^init: \.claude\/settings\.json: "hooks" is an array, not an object/,
    ],
    [".codex/hooks.json", "// ours\n{}", /^init: \.codex\/hooks\.json: is not valid JSON/],
    [
      ".agents/skills/create-verification-skill",
      "a file",
      /^init: \.agents\/skills\/create-verification-skill: is a file where the skill's folder is needed/,
    ],
    [".claude/skills", "a file", /^init: \.claude\/skills: is a file where the link/],
    [
      ".omp/hooks",
      "a file",
      /^init: \.omp\/hooks\/pre\/aletha\.ts: \.omp\/hooks is a file where a folder is needed/,
    ],
    ["AGENTS.md/x", "a folder", /^init: AGENTS\.md: is a folder where a file is needed/],
  ])("refuses the existing %s", (path, text, line) => {
    const lines = refusedRun(repo({ [path]: text }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(line);
  });

  it("refuses an unknown harness, a blank --cli and a --repo that is no <owner>/<repo>", () => {
    const dir = repo();
    const before = tree(dir);
    const result = runInit({ root: dir, harness: "claude,vim", cli: " ", repo: "shop" });
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      'init: --harness: "vim" is no harness init wires; pass names from claude, omp, cursor, codex, separated by commas',
      'init: --cli: must be the one line that runs the aletha CLI in this repository, such as "npx --yes aletha@<version>"',
      "init: --repo: must be <owner>/<repo>, the repository's name on GitHub",
      "init: nothing was written",
    ]);
    expect(tree(dir)).toBe(before);
  });

  it("refuses a --cli the workflow cannot hold, only where a workflow is written", () => {
    const dir = repo({ ".github/workflows/ci.yml": "" });
    const before = tree(dir);
    const result = runInit({ root: dir, repo: "acme/shop", cli: "npx aletha ${{ secrets.X }}" });
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(
      /^init: \.github\/workflows\/aletha\.yml: cli: must not contain \$\{\{/,
    );
    expect(tree(dir)).toBe(before);
  });

  it("refuses what the detection refuses and prints no detection line", () => {
    const dir = mkdtempSync(join(SCRATCH, "bare-"));
    const result = runInit({ root: dir, repo: "acme/shop" });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err).toEqual([
      "init: no manifest init knows at the root: init reads package.json, pom.xml, build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts, Cargo.toml, pyproject.toml, requirements.txt, composer.json, go.mod and go.work; run it in the folder that holds one",
    ]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("requires --cli on a root with no package.json, after printing its detection, writing nothing", () => {
    const dir = mkdtempSync(join(SCRATCH, "cargo-"));
    writeFileSync(join(dir, "Cargo.toml"), '[package]\nname = "app"\n');
    const before = tree(dir);
    const result = runInit({ root: dir, repo: "acme/shop", harness: ALL });
    expect(result).toEqual({
      code: 1,
      out: [
        "stack: none (no package.json)",
        "package manager: none (no package.json)",
        "typescript: no",
        "build tools: cargo (Cargo.toml)",
        "harness: none",
        "ci: none",
      ],
      err: [
        'init: --cli: no package.json here pins aletha: pass the command line that runs it, such as --cli "npx --yes aletha@<version>"',
        "init: nothing was written",
      ],
    });
    expect(tree(dir)).toBe(before);
  });

  it.each([
    ["not JSON", "{ not json", /^\(root\): not JSON: .+/],
    [
      "a hash md5:…",
      `${JSON.stringify({
        version: 1,
        inputs: { cli: "npx aletha", harnesses: [], repo: null },
        files: { "AGENTS.md": { written: null, rendered: `md5:${"0".repeat(32)}` } },
      })}\n`,
      /^files\["AGENTS\.md"\]\.rendered: expected sha256: and 64 lower-case hex digits/,
    ],
  ])(
    "refuses an installed manifest that is %s, with the path and the fix",
    (_kind, text, issue) => {
      const lines = refusedRun(repo({ ".aletha/installed.json": text }));
      expect(lines).toHaveLength(1);
      const prefix = "init: .aletha/installed.json: ";
      const suffix = "; correct the file or move it away, then run again";
      expect(lines[0]?.startsWith(prefix)).toBe(true);
      expect(lines[0]?.endsWith(suffix)).toBe(true);
      expect(lines[0]?.slice(prefix.length, -suffix.length)).toMatch(issue);
    },
  );
});

describe("aletha init: writes stay below the root", () => {
  it.each([
    [".claude", ".claude/skills"],
    [".aletha", ".aletha/policy.json"],
    [".agents", ".agents/skills/create-verification-skill"],
    [".omp", ".omp/hooks/pre/aletha.ts"],
  ])("refuses a %s that is a symlink out of the tree", (folder, path) => {
    const target = outside();
    const dir = repo();
    symlinkSync(target, join(dir, folder));
    const lines = refusedRun(dir, [target]);
    expect(lines).toContain(
      `init: ${path}: ${folder} is a symlink: init writes only below real folders of the root, so nothing lands outside it; put the folder itself there`,
    );
  });

  it("sees no CI behind a symlinked .github and writes no workflow through it", () => {
    const target = outside();
    mkdirSync(join(target, "workflows"));
    writeFileSync(join(target, "workflows/ci.yml"), "");
    const dir = repo();
    symlinkSync(target, join(dir, ".github"));
    const before = tree(target);
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(result.code).toBe(0);
    expect(result.out[5]).toBe("ci: none");
    expect(tree(target)).toBe(before);
  });

  it("refuses a symlinked folder deeper on a path", () => {
    const target = outside();
    const dir = repo();
    mkdirSync(join(dir, ".agents"));
    symlinkSync(target, join(dir, ".agents/skills"));
    const lines = refusedRun(dir, [target]);
    expect(lines).toEqual([
      "init: .agents/skills/create-verification-skill: .agents/skills is a symlink: init writes only below real folders of the root, so nothing lands outside it; put the folder itself there",
    ]);
  });

  it.each([
    [
      ".claude/skills",
      /^init: \.claude\/skills: is a symlink to .+, not to \.\.\/\.agents\/skills: /,
    ],
    [
      ".claude/settings.json",
      /^init: \.claude\/settings\.json: is a symlink to .+: init reads and writes regular files only/,
    ],
    [".aletha/policy.json", /^init: \.aletha\/policy\.json: is a symlink to /],
    ["eslint.config.ratchet.mjs", /^init: eslint\.config\.ratchet\.mjs: is a symlink to /],
    [".gitignore", /^init: \.gitignore: is a symlink to /],
  ])("refuses a %s that is a symlink, and does not read or write through it", (path, line) => {
    const target = outside();
    writeFileSync(join(target, "file"), "{}");
    const dir = repo();
    mkdirSync(join(dir, path, ".."), { recursive: true });
    symlinkSync(path === ".claude/skills" ? target : join(target, "file"), join(dir, path));
    const lines = refusedRun(dir, [target]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(line);
  });

  it("shows a link target's control characters escaped", () => {
    const dir = repo();
    symlinkSync("else\nforged: line", join(dir, ".gitignore"));
    expect(refusedRun(dir)).toEqual([
      "init: .gitignore: is a symlink to else\\u{a}forged: line: init reads and writes regular files only; put the file itself there",
    ]);
  });

  it("creates a planned file exclusively: a link put there after planning is not written through", () => {
    const target = outside();
    writeFileSync(join(target, "file"), "theirs");
    const dir = repo();
    symlinkSync(join(target, "file"), join(dir, "new.json"));
    const applied = applyPlan(dir, [
      { path: "kept.json", change: "kept" },
      { path: "new.json", change: "created", write: { kind: "file", text: "ours" } },
      { path: "later.json", change: "created", write: { kind: "file", text: "ours" } },
    ]);
    expect(applied.done).toEqual([{ path: "kept.json", change: "kept" }]);
    expect(applied.failure).toMatch(/^new\.json: could not be written \(EEXIST/);
    expect(readFileSync(join(target, "file"), "utf8")).toBe("theirs");
    expect(readdirSync(dir).sort()).toEqual(["new.json", "package.json"]);
  });

  it("replaces a file's text without following a link, and never replaces a planned link", () => {
    const target = outside();
    writeFileSync(join(target, "file"), "theirs");
    const dir = repo({ "skills-here": "" });
    symlinkSync(join(target, "file"), join(dir, "hooks.json"));
    const replaced = applyPlan(dir, [
      { path: "hooks.json", change: "updated", write: { kind: "replace", text: "ours" } },
    ]);
    expect(replaced.failure).toMatch(/^hooks\.json: could not be written \(ELOOP/);
    const linked = applyPlan(dir, [
      { path: "skills-here", change: "created", write: { kind: "link", target: "../x" } },
    ]);
    expect(linked.failure).toMatch(/^skills-here: could not be written \(EEXIST/);
    expect(readFileSync(join(target, "file"), "utf8")).toBe("theirs");
    expect(readFileSync(join(dir, "skills-here"), "utf8")).toBe("");
  });

  it("reports a write that fails after others succeeded, with what was written", () => {
    const dir = repo();
    const result = runInit({ root: dir, repo: "acme/shop", harness: "codex" });
    expect(result.code).toBe(0);
    rmSync(join(dir, "AGENTS.md"));
    const applied = applyPlan(dir, [
      { path: "AGENTS.md", change: "created", write: { kind: "file", text: "x\n" } },
      {
        path: ".agents/skills/create-verification-skill",
        change: "created",
        write: { kind: "generator" },
      },
    ]);
    expect(applied.done.map((action) => action.path)).toEqual(["AGENTS.md"]);
    expect(applied.failure).toBe(
      ".agents/skills/create-verification-skill: .agents/skills/create-verification-skill already exists; nothing written (remove it to install the generator again)",
    );
  });
});

describe("aletha init: what it prints of a repository and what it cannot read", () => {
  it.each([
    [{ cli: "npx aletha\nrm -rf ." }, /^init: --cli: must be the one line/],
    [{ cli: "npx\0aletha" }, /^init: --cli: must be the one line/],
    [{ cli: "npx aletha\u0085rm -rf ." }, /^init: --cli: must be the one line/],
    [{ harness: "claude," }, /^init: --harness: "" is no harness init wires/],
    [{ repo: "acme/shop/extra" }, /^init: --repo: must be <owner>\/<repo>/],
    [{ repo: "../.." }, /^init: --repo: must be <owner>\/<repo>/],
  ])("refuses the options %j", (options, line) => {
    const dir = repo();
    const before = tree(dir);
    const result = runInit({ root: dir, repo: "acme/shop", ...options });
    expect(result.code).toBe(1);
    expect(result.err).toHaveLength(2);
    expect(result.err[0]).toMatch(line);
    expect(result.err[1]).toBe("init: nothing was written");
    expect(tree(dir)).toBe(before);
  });

  it("does not take a remote origin that is not on GitHub", () => {
    const dir = repo();
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    for (const args of [
      ["init", "-q"],
      ["remote", "add", "origin", "git@gitlab.com:acme/shop.git"],
    ]) {
      expect(spawnSync("git", args, { cwd: dir, env }).status).toBe(0);
    }
    const result = runInit({ root: dir, harness: "codex" });
    expect(result.code).toBe(1);
    expect(result.err[0]).toMatch(/^init: \.aletha\/policy\.json: .*pass --repo <owner>\/<repo>$/);
    expect(readdirSync(dir).sort()).toEqual([".git", "package.json"]);
  });

  it("names an existing verify skill in the next steps only when its folder name is a skill name", () => {
    const named = repo({ ".agents/skills/verify-shop/SKILL.md": "" });
    expect(runInit({ root: named, repo: "acme/shop" }).out.join("\n")).toContain(
      "npx aletha verify lint .agents/skills/verify-shop --require-verified",
    );
    const forged = repo({ ".agents/skills/verify-x\n9. forged; rm -rf ~/SKILL.md": "" });
    const { out } = runInit({ root: forged, repo: "acme/shop" });
    expect(out.join("\n")).not.toContain("forged");
    expect(out).toContain(
      "   npx aletha verify lint .agents/skills/verify-<app> --require-verified",
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    "refuses a file it may not read with one line, and writes nothing",
    () => {
      const dir = repo({ ".aletha/policy.json": "{}" });
      chmodSync(join(dir, ".aletha/policy.json"), 0o000);
      try {
        const result = runInit({ root: dir, repo: "acme/shop", harness: ALL });
        expect(result.code).toBe(1);
        expect(result.err).toEqual([
          "init: .aletha/policy.json: cannot be read (EACCES): check that init may read it and the folders it is in",
          "init: nothing was written",
        ]);
        expect(readdirSync(dir).sort()).toEqual([".aletha", "package.json"]);
      } finally {
        chmodSync(join(dir, ".aletha/policy.json"), 0o644);
      }
    },
  );

  it("keeps --root for `init detect`, before and after the subcommand", () => {
    const bin = resolve(import.meta.dirname, "../../bin.ts");
    const dir = repo();
    for (const args of [
      ["init", "detect", "--root", dir],
      ["init", "--root", dir, "detect"],
    ]) {
      const result = spawnSync(process.execPath, [bin, ...args], {
        cwd: SCRATCH,
        encoding: "utf8",
      });
      expect(result.stdout.split("\n")[0]).toBe("stack: electron (dependency electron)");
      expect(result.status).toBe(0);
    }
    expect(readdirSync(dir)).toEqual(["package.json"]);
  });
});
