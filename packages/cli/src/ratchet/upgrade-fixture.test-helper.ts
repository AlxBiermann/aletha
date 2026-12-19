import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_BASE,
  UPGRADE_PATH,
  initialPolicy,
  parseBaseline,
  serializeBaseline,
} from "@aletha/core";
import { afterAll, afterEach, expect } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

export const CONFIG = "eslint.config.ratchet.mjs";
export const PRESET = ".aletha/ratchet/ruff.toml";
export const PIN = "uv.lock";
export const POLICY = ".aletha/policy.json";
export const BASELINE = ".aletha/baseline.json";
export const FILES = [CONFIG, PRESET, PIN];
const REASON = "Review pins\n\u001b[31mreason\u202e";
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.org",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.org",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export function fixture(name: string) {
  return resolve(import.meta.dirname, "../../../../fixtures/ratchet", name);
}
export const STATIC = ["--eslint-json", fixture("admit-after.json")];
export const EXEC = ["--sarif", fixture("sarif-three.json")];
export const BEFORE = [
  "--eslint-json",
  fixture("admit-before.json"),
  "--sarif",
  fixture("sarif-two.json"),
  fixture("sarif-golangci.json"),
];

export function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();
}
export function commit(cwd: string, message: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
}
export function run(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return runCli(["ratchet", ...args], { cwd, env: { ...ENV, ...extra } });
}
export function read(cwd: string, file: string) {
  return readFileSync(join(cwd, file), "utf8");
}
function snapshot(cwd: string, file: string, reports: string[]) {
  const result = run(cwd, ["update", "--init", "--baseline", file, ...reports]);
  expect(result.status, result.output).toBe(0);
}
function withHistory(file: string, cleared: string[]) {
  const { counts, values } = parseBaseline(JSON.parse(readFileSync(file, "utf8")));
  return serializeBaseline(counts, new Set(cleared), values);
}

/** Build S and a separate pinned candidate. The expected target is an independent all-tools run. */
function prepare(root: string) {
  const cwd = join(root, "template");
  mkdirSync(join(cwd, ".aletha/ratchet"), { recursive: true });
  initScratchGit({ cwd, env: ENV, quiet: true, branch: "main" });
  const policy = initialPolicy({ repo: "example/repo" });
  policy.protectedPaths = [UPGRADE_PATH, ...FILES, ".aletha/gate.json"];
  writeFileSync(join(cwd, POLICY), JSON.stringify(policy));
  for (const path of [...FILES, ".aletha/gate.json", "source.js"])
    writeFileSync(join(cwd, path), "old\n");
  writeFileSync(join(cwd, ".gitignore"), "ignored\n");
  writeFileSync(join(cwd, ".gitattributes"), `${CONFIG} filter=probe diff=probe\n`);
  const before = join(root, "before.json");
  snapshot(cwd, before, BEFORE);
  writeFileSync(join(cwd, BASELINE), withHistory(before, ["retired", "no-var"]));
  commit(cwd, "S");
  git(cwd, "tag", "start");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "switch", "-qc", "candidate");
  for (const path of FILES) writeFileSync(join(cwd, path), `new ${path}\n$Id$\n`);
  commit(cwd, "pinned candidate");
  const first = join(root, "static.json");
  const second = join(root, "exec.json");
  const all = join(root, "all.json");
  snapshot(cwd, first, STATIC);
  snapshot(cwd, second, EXEC);
  snapshot(cwd, all, [...STATIC, ...EXEC]);
  const args = ["plan-upgrade", "--base", DEFAULT_BASE, "--before", before, "--reason", REASON];
  const result = run(cwd, [...args, "--static", first, "--exec", second]);
  expect(result.status, result.output).toBe(0);
  const target = withHistory(all, ["retired", "golangci-lint/funlen"]);
  git(cwd, "switch", "-q", "main");
  writeFileSync(join(cwd, UPGRADE_PATH), result.stdout);
  commit(cwd, "A: approval alone");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "switch", "-qc", "consume");
  git(cwd, "restore", "--source=candidate", "--", ...FILES);
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "reviewed configs and removal");
  return { cwd, target, proposal: result.stdout, args, all };
}

const roots: string[] = [];
const copies: string[] = [];
afterEach(() => {
  for (const cwd of copies.splice(0)) rmSync(cwd, { recursive: true, force: true });
});
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** One isolated scratch repo per test. Start at the writer's input, before installing the target. */
export function upgradeFixture() {
  const root = mkdtempSync(join(tmpdir(), "aletha-upgrade-"));
  roots.push(root);
  const template = prepare(root);
  return () => {
    const cwd = mkdtempSync(join(root, "case-"));
    copies.push(cwd);
    cpSync(template.cwd, cwd, { recursive: true });
    return { ...template, cwd };
  };
}
