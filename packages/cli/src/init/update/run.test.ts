import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInstalled, renderGateWorkflow, renderInstalled } from "@aletha/core";
import type { InstalledEntry } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import packageJson from "../../../package.json" with { type: "json" };
import { GENERATOR_FILES, TRACKED_SKILL_FILES } from "../../testing/index.ts";
import { runInit } from "../setup/run.ts";
import { planUpdate } from "./plan.ts";
import { runUpdate } from "./run.ts";
import { writeUpdate } from "./write.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-update-write-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const MANIFEST = ".aletha/installed.json";
const WORKFLOW = ".github/workflows/aletha.yml";
const SETTINGS = ".claude/settings.json";
const POLICY = ".aletha/policy.json";
const GATE = ".aletha/gate.json";
const RATCHET = "eslint.config.ratchet.mjs";
const PR_TEMPLATE = ".github/pull_request_template.md";
const SKILL = ".agents/skills/create-verification-skill";
const ALL = "claude,codex,cursor,omp";
const COMMIT = 'git commit -m "chore: update aletha files"';
const CARGO = {
  "Cargo.toml": '[package]\nname = "app"\n',
  "Cargo.lock": "version = 4\n",
  ".github/workflows/ci.yml": "",
};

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
  expect(runInit({ root: dir, repo: "acme/shop", harness: ALL }).err).toEqual([]);
  return dir;
}

/** Every path below `dir` with its kind, mtime and text or link target. */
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
const files = (dir: string) => readInstalled(read(dir, MANIFEST)).files;

/** Sets the manifest entries of `paths` (undefined: removes it). */
function record(dir: string, entries: Readonly<Record<string, InstalledEntry | undefined>>): void {
  const manifest = readInstalled(read(dir, MANIFEST));
  const next: Record<string, InstalledEntry> = { ...manifest.files };
  for (const [path, entry] of Object.entries(entries)) {
    if (entry === undefined) Reflect.deleteProperty(next, path);
    else next[path] = entry;
  }
  writeFileSync(join(dir, MANIFEST), renderInstalled({ ...manifest, files: next }));
}

/** A Cargo root set up for claude, its workflow what an older Aletha wrote and recorded. */
function olderCargo(cli: string): string {
  const dir = folder(CARGO);
  expect(runInit({ root: dir, cli, repo: "o/r", harness: "claude" }).code).toBe(0);
  const older = renderGateWorkflow({ cli });
  writeFileSync(join(dir, WORKFLOW), older);
  record(dir, { [WORKFLOW]: { written: hashOf(older), rendered: hashOf(older) } });
  return dir;
}

const green = (dir: string) => runUpdate({ root: dir, check: true });

describe("aletha update", () => {
  it("replaces a workflow an older aletha wrote, names it protected, and check is green after", () => {
    const cli = "npx --yes aletha@0.0.0";
    const dir = olderCargo(cli);
    const fresh = folder(CARGO);
    expect(runInit({ root: fresh, cli, repo: "o/r", harness: "claude" }).code).toBe(0);
    const result = runUpdate({ root: dir });
    expect(result.err).toEqual([]);
    expect(result.out).toContain(`replaced: ${WORKFLOW}`);
    expect(result.out.slice(-4)).toEqual([
      `updated: ${MANIFEST}`,
      `protected: ${WORKFLOW}: commit them on a branch; the pull request waits for a human merge`,
      "update: 1 replaced, 0 created, 0 changed locally, 0 deleted locally",
      `git add ${WORKFLOW} ${MANIFEST} && ${COMMIT}`,
    ]);
    expect(result.code).toBe(0);
    expect(read(dir, WORKFLOW)).toBe(read(fresh, WORKFLOW));
    const hash = hashOf(read(fresh, WORKFLOW));
    expect(files(dir)[WORKFLOW]).toEqual({ written: hash, rendered: hash });
    expect(green(dir).out.at(-1)).toBe("update: nothing is behind");
    expect(green(dir).code).toBe(0);
  });

  it("shows the difference for a gate config changed locally, writes it not, and check is green after", () => {
    const dir = initialized();
    const rendering = read(dir, GATE);
    const ours = rendering.replace('"run": "npm run test"', '"run": "npm test -- --coverage"');
    writeFileSync(join(dir, GATE), ours);
    record(dir, { [GATE]: { written: hashOf("older"), rendered: hashOf("older") } });
    const result = runUpdate({ root: dir });
    expect(result.err).toEqual([]);
    const at = result.out.indexOf(`changed locally: ${GATE}`);
    expect(result.out.slice(at + 1, at + 3)).toEqual([
      `--- ${GATE} (this repository)`,
      `+++ ${GATE} (aletha ${packageJson.version})`,
    ]);
    expect(result.out).toContain('-      "run": "npm test -- --coverage"');
    expect(result.out).toContain('+      "run": "npm run test"');
    expect(result.out.at(-2)).toBe(
      "update: 0 replaced, 0 created, 1 changed locally, 0 deleted locally",
    );
    expect(read(dir, GATE)).toBe(ours);
    expect(files(dir)[GATE]).toEqual({ written: hashOf("older"), rendered: hashOf(rendering) });
    expect(green(dir).code).toBe(0);
  });

  it("keeps a deleted AGENTS.md deleted, and adopts a repository without a manifest", () => {
    const deleted = initialized();
    rmSync(join(deleted, "AGENTS.md"));
    const kept = runUpdate({ root: deleted });
    expect(kept.out).toContain("deleted locally: AGENTS.md: aletha init creates it again");
    expect(kept.out).toContain(`replaced: ${GATE}`);
    expect(kept.code).toBe(0);
    expect(readdirSync(deleted)).not.toContain("AGENTS.md");
    // Without the file nothing holds the enforcement table, so its gate row goes too.
    expect(read(deleted, GATE)).not.toContain("rule-table");
    expect(green(deleted).code).toBe(0);
    const dir = initialized();
    const rendering = read(dir, POLICY);
    rmSync(join(dir, MANIFEST));
    writeFileSync(join(dir, POLICY), rendering.replace('"maxInProgress": 1', '"maxInProgress": 2'));
    const result = runUpdate({ root: dir, repo: "acme/shop" });
    expect(result.err).toEqual([]);
    expect(result.out).toContain(`changed locally: ${POLICY}`);
    expect(result.out).toContain(`created: ${MANIFEST}`);
    const current = [...TRACKED_SKILL_FILES, GATE, RATCHET, WORKFLOW, PR_TEMPLATE, "AGENTS.md"];
    expect(Object.keys(files(dir)).sort()).toEqual([...current, POLICY].sort());
    for (const path of current) {
      const hash = hashOf(read(dir, path));
      expect(files(dir)[path]).toEqual({ written: hash, rendered: hash });
    }
    const shown = hashOf(rendering);
    expect(files(dir)[POLICY]).toEqual({ written: shown, rendered: shown });
    expect(green(dir).out.at(-1)).toBe("update: nothing is behind");
    expect(green(dir).code).toBe(0);
  });

  it("writes nothing while one path is refused, and nothing through a link put there after planning", () => {
    const dir = olderCargo("npx aletha@1");
    writeFileSync(join(dir, SETTINGS), "[]");
    const before = tree(dir);
    const refused = runUpdate({ root: dir });
    expect(refused.err).toEqual([expect.stringMatching(/^update: \.claude\/settings\.json: /)]);
    expect(refused.code).toBe(1);
    expect(tree(dir)).toBe(before);
    rmSync(join(dir, SETTINGS));
    const plan = planUpdate({ root: dir });
    if ("code" in plan) throw new Error(plan.err.join("\n"));
    writeFileSync(join(dir, "outside.yml"), "ours\n");
    rmSync(join(dir, WORKFLOW));
    symlinkSync("../../outside.yml", join(dir, WORKFLOW));
    const manifest = read(dir, MANIFEST);
    const raced = writeUpdate(plan);
    expect(raced.out).toContain(`created: ${SETTINGS}`);
    expect(raced.err[0]).toMatch(
      /^update: \.github\/workflows\/aletha\.yml: could not be written \(/,
    );
    expect(raced.err[1]).toMatch(/^update: stopped after 1 of 3 paths; /);
    expect(raced.code).toBe(1);
    expect(read(dir, "outside.yml")).toBe("ours\n");
    expect(read(dir, MANIFEST)).toBe(manifest);
  });

  it("checks each path again from the root before writing it: a parent swapped for a link, a file edited", () => {
    const dir = olderCargo("npx aletha@1");
    const swapped = planUpdate({ root: dir });
    if ("code" in swapped) throw new Error(swapped.err.join("\n"));
    const outside = mkdtempSync(join(SCRATCH, "outside-"));
    rmSync(outside, { recursive: true });
    renameSync(join(dir, ".github"), outside);
    symlinkSync(outside, join(dir, ".github"));
    const older = read(dir, WORKFLOW);
    const linked = writeUpdate(swapped);
    expect(linked.err[0]).toBe(
      `update: ${WORKFLOW}: could not be written (.github is a symlink: init writes only below real folders of the root, so nothing lands outside it; put the folder itself there): the path changed since update read it, or update may not write there`,
    );
    expect(read(outside, "workflows/aletha.yml")).toBe(older);
    rmSync(join(dir, ".github"));
    renameSync(outside, join(dir, ".github"));
    const edited = planUpdate({ root: dir });
    if ("code" in edited) throw new Error(edited.err.join("\n"));
    writeFileSync(join(dir, WORKFLOW), `${older}# ours\n`);
    const manifest = read(dir, MANIFEST);
    const result = writeUpdate(edited);
    expect(result.err[0]).toMatch(
      /^update: \.github\/workflows\/aletha\.yml: could not be written \(its text changed\)/,
    );
    expect(result.code).toBe(1);
    expect(read(dir, WORKFLOW)).toBe(`${older}# ours\n`);
    expect(read(dir, MANIFEST)).toBe(manifest);
  });

  it.skipIf(process.getuid?.() === 0)(
    "stops at a write that fails, leaves the manifest, and the next run converges",
    () => {
      const cli = "npx aletha@1";
      const dir = olderCargo(cli);
      writeFileSync(join(dir, SETTINGS), read(dir, SETTINGS).replaceAll(cli, "npx aletha@9"));
      const manifest = read(dir, MANIFEST);
      chmodSync(join(dir, WORKFLOW), 0o444);
      const failed = runUpdate({ root: dir });
      chmodSync(join(dir, WORKFLOW), 0o644);
      expect(failed.out).toContain(`replaced: ${SETTINGS}`);
      expect(failed.err[0]).toMatch(
        /^update: \.github\/workflows\/aletha\.yml: could not be written \(EACCES/,
      );
      expect(failed.err[1]).toMatch(/^update: stopped after 1 of 3 paths; /);
      expect(failed.code).toBe(1);
      expect(read(dir, MANIFEST)).toBe(manifest);
      const rerun = runUpdate({ root: dir });
      expect(rerun.out).toContain(`current: ${SETTINGS}`);
      expect(rerun.out).toContain(`replaced: ${WORKFLOW}`);
      expect(rerun.code).toBe(0);
      expect(green(dir).code).toBe(0);
    },
  );

  it("creates new files, the whole generator skill too, and changes nothing on a second run", () => {
    const dir = initialized();
    rmSync(join(dir, SKILL), { recursive: true });
    rmSync(join(dir, RATCHET));
    const created = [...GENERATOR_FILES, RATCHET];
    record(dir, Object.fromEntries(created.map((path) => [path, undefined])));
    const first = runUpdate({ root: dir });
    expect(first.err).toEqual([]);
    expect(first.out.filter((line) => line.startsWith("created: "))).toEqual(
      created.map((path) => `created: ${path}`),
    );
    expect(first.out).toContain(`updated: ${MANIFEST}`);
    expect(first.out).toContain(
      `update: 0 replaced, ${String(created.length)} created, 0 changed locally, 0 deleted locally`,
    );
    const before = tree(dir);
    const second = runUpdate({ root: dir });
    expect(tree(dir)).toBe(before);
    expect(second.out).toContain(`kept: ${MANIFEST}`);
    expect(second.out.at(-1)).toBe(
      "update: 0 replaced, 0 created, 0 changed locally, 0 deleted locally",
    );
    expect(second.code).toBe(0);
  });

  it("leaves a deleted skill deleted, whole, when its template has a file the manifest lacks", () => {
    const dir = initialized();
    const correct = ".agents/skills/correct";
    const later = [`${SKILL}/references/web.md`, `${correct}/references/triage.md`];
    for (const skill of [SKILL, correct]) rmSync(join(dir, skill), { recursive: true });
    record(dir, Object.fromEntries(later.map((path) => [path, undefined])));
    const check = runUpdate({ root: dir, check: true });
    expect(check.out).toEqual(
      expect.arrayContaining(TRACKED_SKILL_FILES.map((path) => `deleted locally: ${path}`)),
    );
    expect(check.code).toBe(0);
    const before = tree(join(dir, ".agents"));
    const result = runUpdate({ root: dir });
    expect(result.err).toEqual([]);
    expect(result.out.filter((line) => line.startsWith("created: "))).toEqual([]);
    expect(result.out).toContain(
      `update: 0 replaced, 0 created, 0 changed locally, ${String(TRACKED_SKILL_FILES.length)} deleted locally`,
    );
    expect(tree(join(dir, ".agents"))).toBe(before);
    // The way back is init's, whole again.
    expect(runInit({ root: dir, repo: "acme/shop", harness: ALL }).code).toBe(0);
    for (const path of TRACKED_SKILL_FILES) expect(read(dir, path)).not.toBe("");
  });

  it("moves a pinned aletha release to the running one in every file that holds it", () => {
    const dir = folder(CARGO);
    expect(
      runInit({ root: dir, cli: "npx --yes aletha@0.0.1", repo: "o/r", harness: "claude" }).code,
    ).toBe(0);
    const cli = `npx --yes aletha@${packageJson.version}`;
    const fresh = folder(CARGO);
    expect(runInit({ root: fresh, cli, repo: "o/r", harness: "claude" }).code).toBe(0);
    const result = runUpdate({ root: dir });
    expect(result.err).toEqual([]);
    const moved = [SETTINGS, GATE, WORKFLOW, PR_TEMPLATE, "AGENTS.md"];
    expect(result.out.filter((line) => line.startsWith("replaced: "))).toEqual(
      moved.map((path) => `replaced: ${path}`),
    );
    for (const path of moved) expect(read(dir, path)).toBe(read(fresh, path));
    expect(readInstalled(read(dir, MANIFEST)).inputs.cli).toBe(cli);
    expect(green(dir).out.at(-1)).toBe("update: nothing is behind");
    expect(green(dir).code).toBe(0);
  });
});
