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
export const ENV = {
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
export const OLD = ["--eslint-json", fixture("admit-before.json")];
export const BEFORE = [
  ...OLD,
  "--sarif",
  fixture("sarif-two.json"),
  fixture("sarif-golangci.json"),
];
export const BASE = ["--base", DEFAULT_BASE];
export const IF_CHANGED = "--admit-new-rules-if-changed";
export const REVIEWED = "--reviewed-upgrade";
export const PATHS = [CONFIG, PIN, ".aletha/ratchet"];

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
  accept(cwd, ["update", "--init", "--baseline", file, ...reports]);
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
  const args = ["plan-upgrade", ...BASE, "--before", before, "--reason", REASON];
  const proposal = accept(cwd, [...args, "--static", first, "--exec", second]);
  const target = withHistory(all, ["retired", "golangci-lint/funlen"]);
  git(cwd, "switch", "-q", "main");
  writeFileSync(join(cwd, UPGRADE_PATH), proposal);
  commit(cwd, "A: approval alone");
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "switch", "-qc", "consume");
  git(cwd, "restore", "--source=candidate", "--", ...FILES);
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "reviewed configs and removal");
  return { cwd, target, proposal, args, all };
}

const root = mkdtempSync(join(tmpdir(), "aletha-upgrade-"));
const copies: string[] = [];
afterEach(() => {
  for (const cwd of copies.splice(0)) rmSync(cwd, { recursive: true, force: true });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
const template = prepare(root);

/** Start each case at the config-only commit, before installing the target. */
export function scratch() {
  const cwd = mkdtempSync(join(root, "case-"));
  copies.push(cwd);
  cpSync(template.cwd, cwd, { recursive: true });
  return { ...template, cwd };
}

export function check(mode = "static+exec", reports = STATIC, paths = PATHS) {
  return ["check", ...reports, ...BASE, IF_CHANGED, ...paths, REVIEWED, mode];
}
export function accept(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = run(cwd, args, env);
  expect(result.status, result.output).toBe(0);
  return result.stdout;
}
export function consumeAgain(cwd: string) {
  git(cwd, "update-ref", DEFAULT_BASE, "HEAD");
  git(cwd, "restore", "--source=consume", "--", ...FILES, BASELINE, POLICY);
  rmSync(join(cwd, UPGRADE_PATH));
  commit(cwd, "consume revised approval");
}
export function approve(cwd: string, text: string | Buffer) {
  git(cwd, "switch", "-qc", "revised", "start");
  writeFileSync(join(cwd, UPGRADE_PATH), text);
  commit(cwd, "revised proposal");
  consumeAgain(cwd);
}

/** A trace of real Git invocations detects a second name lookup even when the ref stays put. */
export function checkedOnce(cwd: string, args: string[]) {
  const trace = join(cwd, ".git/trace");
  const out = accept(cwd, args, {
    GIT_TRACE2_EVENT: trace,
    GIT_DIR: "/missing",
    GIT_INDEX_FILE: "/missing",
  });
  const commands = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; argv?: string[] });
  expect(
    commands.filter(
      ({ event, argv }) => event === "start" && argv?.some((arg) => arg.includes(DEFAULT_BASE)),
    ),
  ).toHaveLength(1);
  return out;
}
