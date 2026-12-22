import { createHash } from "node:crypto";
import {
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
import { join } from "node:path";
import { readInstalled, renderGateWorkflow, renderInstalled } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { GENERATOR_FILES, TRACKED_SKILL_FILES } from "../../testing/index.ts";
import { runInit } from "../setup/run.ts";
import { movedCli } from "./plan.ts";
import { runUpdate } from "./run.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-update-run-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const MANIFEST_PATH = ".aletha/installed.json";
const WORKFLOW = ".github/workflows/aletha.yml";
const SETTINGS = ".claude/settings.json";
const POLICY = ".aletha/policy.json";
/** The hook files of all four harnesses, in the order the manifest records the harnesses. */
const HOOK_FILES = [
  SETTINGS,
  ".omp/hooks/pre/aletha.ts",
  ".cursor/hooks.json",
  ".codex/hooks.json",
];
const NODE_FILES = [
  ...TRACKED_SKILL_FILES,
  ...HOOK_FILES,
  POLICY,
  ".aletha/gate.json",
  "eslint.config.ratchet.mjs",
  WORKFLOW,
  ".github/pull_request_template.md",
  "AGENTS.md",
];
// The Cargo cases have one hook, policy, gate, Clippy preset, workflow, PR template and AGENTS.md.
const CARGO_COUNT = TRACKED_SKILL_FILES.length + 7;

/** A fresh folder with `files` (path to text). */
function folder(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** A repository on GitHub Actions with `package.json`, set up by `init` with all four harnesses. */
function initialized(): string {
  const dir = folder({
    "package.json": JSON.stringify({ name: "app", scripts: { test: "node --test" } }),
    ".github/workflows/ci.yml": "",
  });
  const result = runInit({ root: dir, repo: "acme/shop", harness: "claude,codex,cursor,omp" });
  expect(result.err).toEqual([]);
  return dir;
}

/** Every path below `dir` with its kind, mtime and text or link target: what `update` may not change. */
function tree(dir: string): string {
  const paths = (readdirSync(dir, { recursive: true }) as string[]).sort();
  return JSON.stringify(
    paths.map((path) => {
      const file = join(dir, path);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) return [path, "->", readlinkSync(file)];
      return [path, stat.mtimeMs, stat.isFile() ? readFileSync(file, "utf8") : null];
    }),
  );
}

const read = (dir: string, path: string): string => readFileSync(join(dir, path), "utf8");
const hashOf = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** `runUpdate` on `dir` with `flags`, asserting that it leaves the tree byte for byte as it was. */
function check(dir: string, flags: { readonly repo?: string; readonly cli?: string } = {}) {
  const before = tree(dir);
  const result = runUpdate({ root: dir, check: true, ...flags });
  expect(tree(dir)).toBe(before);
  return result;
}

describe("aletha update --check", () => {
  it("names every file current right after init, and the verify skill as not updated", () => {
    const dir = initialized();
    mkdirSync(join(dir, ".agents/skills/verify-shop"));
    const result = check(dir);
    expect(result.err).toEqual([]);
    expect(result.out).toEqual([
      ...NODE_FILES.map((path) => `current: ${path}`),
      "not updated: .agents/skills/verify-shop: written by the create-verification-skill skill for this repository, not copied from a template; to regenerate it run that skill, then npx aletha verify lint .agents/skills/verify-shop --require-verified",
      `update: ${String(NODE_FILES.length)} current, 0 will be replaced, 0 changed locally, 0 deleted locally, 0 will be created`,
      "update: nothing is behind",
    ]);
    expect(result.code).toBe(0);
  });

  it("names a workflow of an older aletha and a hook of another CLI line as behind", () => {
    const cli = "npx --yes aletha@0.0.0";
    const dir = folder({
      "Cargo.toml": '[package]\nname = "app"\n',
      "Cargo.lock": "version = 4\n",
      ".github/workflows/ci.yml": "",
    });
    expect(runInit({ root: dir, cli, repo: "o/r", harness: "claude" }).code).toBe(0);
    const older = renderGateWorkflow({ cli });
    writeFileSync(join(dir, WORKFLOW), older);
    const manifest = readInstalled(read(dir, MANIFEST_PATH));
    const files = {
      ...manifest.files,
      [WORKFLOW]: { written: hashOf(older), rendered: hashOf(older) },
    };
    writeFileSync(join(dir, MANIFEST_PATH), renderInstalled({ ...manifest, files }));
    writeFileSync(join(dir, SETTINGS), read(dir, SETTINGS).replaceAll(cli, "npx aletha@9"));
    const result = check(dir);
    expect(result.out).toContain(`will be replaced: ${SETTINGS}`);
    expect(result.out).toContain(`will be replaced: ${WORKFLOW}`);
    expect(result.out.slice(-2)).toEqual([
      `update: ${String(CARGO_COUNT - 2)} current, 2 will be replaced, 0 changed locally, 0 deleted locally, 0 will be created`,
      `update: behind: ${SETTINGS}, ${WORKFLOW}`,
    ]);
    expect(result.code).toBe(1);
  });

  it("names an AGENTS.md edited or deleted after init changed or deleted locally, and drops the gate row of a deleted one", () => {
    const dir = initialized();
    writeFileSync(join(dir, "AGENTS.md"), `${read(dir, "AGENTS.md")}\nOur own rule.\n`);
    const edited = check(dir);
    expect(edited.out).toContain("changed locally: AGENTS.md");
    expect(edited.out.at(-1)).toBe("update: nothing is behind");
    expect(edited.code).toBe(0);
    rmSync(join(dir, "AGENTS.md"));
    const deleted = check(dir);
    expect(deleted.out).toContain("deleted locally: AGENTS.md");
    expect(deleted.out.slice(-2)).toEqual([
      `update: ${String(NODE_FILES.length - 2)} current, 1 will be replaced, 0 changed locally, 1 deleted locally, 0 will be created`,
      "update: behind: .aletha/gate.json",
    ]);
    expect(deleted.code).toBe(1);
  });

  it("names a policy changed locally and behind on a repository without a manifest", () => {
    const dir = initialized();
    rmSync(join(dir, MANIFEST_PATH));
    const policy = JSON.parse(read(dir, POLICY)) as { wip: { maxInProgress: number } };
    policy.wip.maxInProgress = 2;
    writeFileSync(join(dir, POLICY), `${JSON.stringify(policy, null, 2)}\n`);
    const result = check(dir, { repo: "acme/shop" });
    expect(result.out).toContain(`changed locally: ${POLICY}`);
    expect(result.out.at(-1)).toBe(`update: behind: ${POLICY}`);
    expect(result.code).toBe(1);
  });

  it("names a symlinked AGENTS.md changed locally, not behind, as init keeps it", () => {
    const dir = folder({
      "package.json": JSON.stringify({ name: "app" }),
      ".github/workflows/ci.yml": "",
      "CLAUDE.md": "# Ours\n",
    });
    symlinkSync("CLAUDE.md", join(dir, "AGENTS.md"));
    expect(runInit({ root: dir, repo: "acme/shop", harness: "claude" }).code).toBe(0);
    const result = check(dir);
    expect(result.err).toEqual([]);
    expect(result.out).toContain("changed locally: AGENTS.md");
    expect(result.out.at(-1)).toBe("update: nothing is behind");
    expect(result.code).toBe(0);
  });

  it("names a folder and a symlinked folder inside the generator skill changed locally, not behind, as init keeps the skill", () => {
    const dir = initialized();
    const skill = ".agents/skills/create-verification-skill";
    rmSync(join(dir, skill, "SKILL.md"));
    mkdirSync(join(dir, skill, "SKILL.md"));
    rmSync(join(dir, skill, "references"), { recursive: true });
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync("../../../elsewhere", join(dir, skill, "references"));
    expect(runInit({ root: dir, harness: "claude,codex,cursor,omp" }).code).toBe(0);
    const result = check(dir);
    expect(result.err).toEqual([]);
    expect(result.out.filter((line) => line.includes(skill))).toEqual(
      GENERATOR_FILES.map((path) => `changed locally: ${path}`),
    );
    expect(result.out.at(-1)).toBe("update: nothing is behind");
    expect(result.code).toBe(0);
  });

  it("refuses a policy init refuses when no repository is known, with init's lines", () => {
    const dir = initialized();
    rmSync(join(dir, MANIFEST_PATH));
    rmSync(join(dir, POLICY));
    symlinkSync("../package.json", join(dir, POLICY));
    const initLines = (): string[] =>
      runInit({ root: dir, harness: "claude,codex,cursor,omp" })
        .err.filter((line) => line !== "init: nothing was written")
        .map((line) => line.replace(/^init: /, "update: "));
    const linked = check(dir);
    expect(linked.err).toEqual([
      "update: .aletha/policy.json: is a symlink to ../package.json: init reads and writes regular files only; put the file itself there",
    ]);
    expect(linked.err).toEqual(initLines());
    expect(linked.code).toBe(1);
    rmSync(join(dir, POLICY));
    writeFileSync(join(dir, POLICY), "{");
    const broken = check(dir);
    expect(broken.err[0]).toMatch(/^update: \.aletha\/policy\.json: is not JSON \(/);
    expect(broken.err).toEqual(initLines());
    expect(broken.code).toBe(1);
  });

  it("takes the repository from the policy init kept without one, and refuses only without a policy", () => {
    const dir = initialized();
    rmSync(join(dir, MANIFEST_PATH));
    expect(runInit({ root: dir, harness: "claude,codex,cursor,omp" }).code).toBe(0);
    expect(readInstalled(read(dir, MANIFEST_PATH)).inputs.repo).toBeNull();
    const kept = check(dir);
    expect(kept.out).toContain(`current: ${POLICY}`);
    expect(kept.out.at(-1)).toBe("update: nothing is behind");
    expect(kept.code).toBe(0);
    rmSync(join(dir, POLICY));
    const absent = check(dir);
    expect(absent.err).toEqual([
      "update: .aletha/policy.json: the repository's name on GitHub is not known (the remote origin of this folder names none): pass --repo <owner>/<repo>",
    ]);
    expect(absent.code).toBe(1);
  });

  it("keeps a local-tracker policy without board in init, and refuses it in update naming --repo", () => {
    const dir = initialized();
    rmSync(join(dir, MANIFEST_PATH));
    expect(runInit({ root: dir, harness: "claude,codex,cursor,omp" }).code).toBe(0);
    const policy = JSON.parse(read(dir, POLICY)) as Record<string, unknown>;
    const local = { ...policy, tracker: { adapter: "local" } };
    Reflect.deleteProperty(local, "board");
    const text = JSON.stringify(local);
    writeFileSync(join(dir, POLICY), text);
    const init = runInit({ root: dir, harness: "claude,codex,cursor,omp" });
    expect(init.code).toBe(0);
    expect(read(dir, POLICY)).toBe(text);
    const result = check(dir);
    expect(result.err).toEqual([
      "update: .aletha/policy.json: the repository's name on GitHub is not known (the remote origin of this folder names none): pass --repo <owner>/<repo>",
    ]);
    expect(result.code).toBe(1);
  });

  it("refuses a manifest that is not JSON and one with an md5 hash, writing nothing", () => {
    const dir = initialized();
    const text = read(dir, MANIFEST_PATH);
    writeFileSync(join(dir, MANIFEST_PATH), "{");
    const broken = check(dir);
    expect(broken.out).toEqual([]);
    expect(broken.err[0]).toMatch(/^update: \.aletha\/installed\.json: \(root\): not JSON: /);
    expect(broken.code).toBe(1);
    writeFileSync(
      join(dir, MANIFEST_PATH),
      text.replace(/"written": "sha256:[0-9a-f]+"/, '"written": "md5:0"'),
    );
    const md5 = check(dir);
    expect(md5.err).toEqual([
      'update: .aletha/installed.json: files[".agents/skills/correct/SKILL.md"].written: expected sha256: and 64 lower-case hex digits',
    ]);
    expect(md5.code).toBe(1);
  });

  it("refuses a hook file init cannot merge and a symlink at a templated path, as init does", () => {
    const dir = initialized();
    writeFileSync(join(dir, ".cursor/hooks.json"), "[]");
    rmSync(join(dir, POLICY));
    symlinkSync("../policy.json", join(dir, POLICY));
    const result = check(dir);
    expect(result.out).toEqual([]);
    expect(result.err).toEqual([
      expect.stringMatching(/^update: \.cursor\/hooks\.json: /),
      "update: .aletha/policy.json: is a link where a file is needed: update compares regular files only; put the file itself there",
    ]);
    expect(result.code).toBe(1);
  });

  it("refuses a policy file init refuses also when the repository is known", () => {
    const dir = initialized();
    writeFileSync(join(dir, POLICY), '{"version": 1}\n');
    const result = check(dir);
    const initLines = runInit({ root: dir, repo: "acme/shop", harness: "claude,codex,cursor,omp" })
      .err.filter((line) => line !== "init: nothing was written")
      .map((line) => line.replace(/^init: /, "update: "));
    expect(result.err[0]).toMatch(/^update: \.aletha\/policy\.json: /);
    expect(result.err).toEqual(initLines);
    expect(result.code).toBe(1);
  });

  describe("a pinned aletha", () => {
    /** A Cargo root set up for claude with `cli`. */
    const pinned = (cli: string): string => {
      const dir = folder({
        "Cargo.toml": '[package]\nname = "app"\n',
        "Cargo.lock": "version = 4\n",
        ".github/workflows/ci.yml": "",
      });
      expect(runInit({ root: dir, cli, repo: "o/r", harness: "claude" }).code).toBe(0);
      return dir;
    };

    it("names the files that hold an older release behind", () => {
      const result = check(pinned("npx --yes aletha@0.0.1"));
      expect(result.out.slice(-2)).toEqual([
        `update: ${String(CARGO_COUNT - 5)} current, 5 will be replaced, 0 changed locally, 0 deleted locally, 0 will be created`,
        `update: behind: ${SETTINGS}, .aletha/gate.json, ${WORKFLOW}, .github/pull_request_template.md, AGENTS.md`,
      ]);
      expect(result.code).toBe(1);
    });

    it("keeps a newer release, the unreleased 0.0.0, every other line form and a --cli given", () => {
      for (const [cli, flags] of [
        ["npx --yes aletha@99.0.0", {}],
        ["npx --yes aletha@0.0.0", {}],
        ["npx --yes aletha@0.0.1-rc.1", {}],
        ["npx --yes aletha@00.0.1", {}],
        ["npx -y aletha@0.0.1", {}],
        ["npx aletha@1", {}],
        ["pnpm exec aletha", {}],
        ["npx --yes aletha@0.0.1", { cli: "npx --yes aletha@0.0.1" }],
      ] as const) {
        const result = check(pinned(cli), flags);
        expect(result.out.filter((line) => !line.startsWith("current: ")).slice(0, -2)).toEqual([]);
        expect(result.out.at(-1)).toBe("update: nothing is behind");
        expect(result.code).toBe(0);
      }
    });

    it("moves a pinned aletha only to a newer release, comparing numbers", () => {
      expect(movedCli("npx --yes aletha@0.9.0", "0.10.0")).toBe("npx --yes aletha@0.10.0");
      expect(movedCli("npx --yes aletha@1.9.9", "2.0.0")).toBe("npx --yes aletha@2.0.0");
      expect(movedCli("npx --yes aletha@0.10.0", "0.9.0")).toBe("npx --yes aletha@0.10.0");
      expect(movedCli("npx --yes aletha@0.10.0", "0.10.0")).toBe("npx --yes aletha@0.10.0");
      expect(movedCli("npx --yes aletha@0.9.0", "0.10.0-rc.1")).toBe("npx --yes aletha@0.9.0");
      expect(movedCli("npx --yes aletha@0.9.0-rc.1", "0.10.0")).toBe("npx --yes aletha@0.9.0-rc.1");
      expect(movedCli("npx --yes aletha@00.0.1", "0.10.0")).toBe("npx --yes aletha@00.0.1");
    });
  });
});
