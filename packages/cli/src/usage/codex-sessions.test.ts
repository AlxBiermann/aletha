import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { parseUsageFile } from "@aletha/core";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recordUsage } from "../hook/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { recordSessions } from "./record.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const MAIN = readFileSync(join(REPO_ROOT, "fixtures/usage/codex/rollout-main.jsonl"), "utf8");
const USAGE = ".aletha/evidence/7/usage.jsonl";
const SINCE = new Date("2026-12-05T00:00:00.000Z");
const NOW = new Date("2026-12-05T12:00:00.000Z");
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(?:GIT_|ALETHA_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(key),
    ),
  ),
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-codex-usage-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

let root = "";
let home = "";
beforeEach(() => {
  root = mkdtempSync(join(SCRATCH, "repo-"));
  home = mkdtempSync(join(SCRATCH, "home-"));
  cpSync(join(REPO_ROOT, "fixtures/hook/repo"), root, { recursive: true });
  initScratchGit({ cwd: root, env: ENV, quiet: true, branch: "main" });
  for (const args of [
    ["add", "-A"],
    ["commit", "-q", "-m", "base"],
    ["switch", "-q", "-c", "bot/7-probe"],
  ]) {
    const result = spawnSync("git", args, { cwd: root, env: ENV, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
  }
});

/** A session file of `id` that ran in `cwd`, in the folder of `day` below `codex`. */
function session(
  id: string,
  cwd: string,
  { day = "2026/12/05", codex = join(home, ".codex") } = {},
) {
  const [header = "", ...rest] = MAIN.split("\n");
  const meta = JSON.parse(header) as { payload: object };
  const timestamp = `${day.replaceAll("/", "-")}T09:00:00.000Z`;
  const own = { ...meta, payload: { ...meta.payload, id, cwd, timestamp } };
  const file = join(codex, "sessions", day, `rollout-${id}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [JSON.stringify(own), ...rest].join("\n"));
  return file;
}

const record = (env: NodeJS.ProcessEnv = ENV) =>
  recordSessions({ cwd: root, home, env, now: NOW, since: SINCE });
const recorded = (): string[] =>
  existsSync(join(root, USAGE))
    ? parseUsageFile(readFileSync(join(root, USAGE), "utf8"), 7).map(
        ({ harness, session: id }) => `${harness}:${id}`,
      )
    : [];

describe("aletha usage record", { timeout: 30_000 }, () => {
  it("finds codex sessions of this work tree and no other, compressed ones too", () => {
    session("here", root);
    session("elsewhere", `${root}-other`);
    session("below", join(root, "packages"));
    session("before", root, { day: "2026/12/01" });
    const packed = session("packed", root);
    writeFileSync(`${packed}.zst`, zstdCompressSync(readFileSync(packed)));
    rmSync(packed);
    const { exitCode, stdout, stderr } = record();
    expect([exitCode, stderr]).toEqual([0, ""]);
    expect(stdout).toContain("2 sessions since");
    expect(recorded()).toEqual(["codex:here", "codex:packed"]);
    // A second run adds no line: the totals are those of each session's last one.
    const before = readFileSync(join(root, USAGE), "utf8");
    record();
    expect(readFileSync(join(root, USAGE), "utf8")).toBe(before);
  });

  it("finds a codex session by its first line alone, whatever its length and what follows it", () => {
    // Another repository's session, cut off far behind its header: only a whole read would trip.
    const other = session("other", `${root}-other`);
    const noise = Array.from({ length: 200_000 }, (_, i) => String((i * 7919) % 1_000_003)).join();
    const packed = zstdCompressSync(Buffer.from(`${readFileSync(other, "utf8")}${noise}`));
    writeFileSync(`${other}.zst`, packed.subarray(0, packed.length - 100));
    rmSync(other);
    // A header longer than the first read, as the instructions in it make it.
    const long = session("long", root);
    const [head = "", ...rest] = readFileSync(long, "utf8").split("\n");
    const meta = JSON.parse(head) as { payload: object };
    const wide = JSON.stringify({ ...meta, payload: { ...meta.payload, instructions: noise } });
    writeFileSync(long, [wide, ...rest].join("\n"));
    const { exitCode, stderr } = record();
    expect([exitCode, stderr]).toEqual([0, ""]);
    expect(recorded()).toEqual(["codex:long"]);
  });

  it("finds codex sessions below CODEX_HOME instead of the home folder", () => {
    const codex = join(home, "elsewhere");
    session("moved", root, { codex });
    session("default", root);
    expect(record({ ...ENV, CODEX_HOME: codex }).exitCode).toBe(0);
    expect(recorded()).toEqual(["codex:moved"]);
  });

  it("records the codex session a stop names, and names a file whose counts contradict", () => {
    const file = session("here", root);
    const stop = (path: string) =>
      recordUsage({
        harness: "codex",
        stdin: JSON.stringify({ session_id: "here", transcript_path: path }),
        cwd: root,
        root,
        ticket: { issue: 7, local: false },
        now: NOW,
      });
    expect(stop(file)).toBe("");
    expect(recorded()).toEqual(["codex:here"]);
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    writeFileSync(file, [...lines, lines[4]].join("\n"));
    const text = readFileSync(join(root, USAGE), "utf8");
    expect(stop(file)).toMatch(/^hook stop: token usage not recorded: .*counts fall\n$/);
    expect(readFileSync(join(root, USAGE), "utf8")).toBe(text);
    expect(record()).toMatchObject({ exitCode: 1 });
  });

  it("cursor is not measured: its session records nothing and the run says so", () => {
    const stdin = JSON.stringify({ conversation_id: "c", transcript_path: "/t.jsonl" });
    const ticket = { issue: 7, local: false };
    expect(recordUsage({ harness: "cursor", stdin, cwd: root, root, ticket })).toBe("");
    const quiet = record();
    expect(quiet.stderr).not.toContain("Cursor");
    const hooks = { version: 1, hooks: { stop: [{ command: "x hook stop --harness cursor" }] } };
    mkdirSync(join(root, ".cursor"), { recursive: true });
    writeFileSync(join(root, ".cursor/hooks.json"), JSON.stringify(hooks));
    const { stderr } = record();
    expect(stderr.split("\n").filter((line) => line.includes("Cursor"))).toEqual([
      "usage record: Cursor sessions are not measured: Cursor documents no file with their token counts",
    ]);
    expect(recorded()).toEqual([]);
  });
});
