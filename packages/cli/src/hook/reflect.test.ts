import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import type { Harness } from "./codecs.ts";
import { startHook } from "./start.ts";
import { stopHook } from "./stop.ts";
import type { GateRunner } from "./stop.ts";

const FIXTURE = resolve(import.meta.dirname, "../../../../fixtures/hook/repo");
const QUEUE = ".aletha/corrections.jsonl";
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:GIT_|ALETHA_)/.test(key)),
  ),
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-reflect-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

let dir = "";
/** The fixture repository on ticket branch 7, its gate asking to reflect after 60 minutes. */
beforeEach(() => {
  dir = mkdtempSync(join(SCRATCH, "repo-"));
  cpSync(FIXTURE, dir, { recursive: true });
  config({ reflect: { afterMinutes: 60 } });
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  for (const args of [
    ["add", "-A"],
    ["commit", "-q", "-m", "base"],
    ["switch", "-q", "-c", "bot/7-probe"],
  ]) {
    const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
  }
});

function config(stop?: object): void {
  const checks = [{ id: "x", run: "true" }];
  writeFileSync(join(dir, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks, stop }));
}

/** Starts `session` as `aletha hook start` does, `minutes` ago, and changes the work tree. */
function start(session: string, minutes: number): void {
  startHook({
    harness: "claude",
    stdin: JSON.stringify({ session_id: session }),
    cwd: dir,
    env: ENV,
  });
  const name = createHash("sha256").update(session).digest("hex");
  const began = new Date(Date.now() - minutes * 60_000);
  utimesSync(join(dir, `.aletha/.cache/sessions/${name}.json`), began, began);
  appendFileSync(join(dir, "work.txt"), "work\n");
}

const green: GateRunner = () => Promise.resolve({ report: "gate: GREEN", green: true, red: [] });
const red: GateRunner = () =>
  Promise.resolve({ report: "✖ x\n\ngate: RED (x)", green: false, red: ["x"] });

/** The reason `session`'s stop is held with, or null when it goes through. */
async function stop(
  session: string,
  runner: GateRunner = green,
  active = false,
  harness: Harness = "claude",
): Promise<string | null> {
  const id = harness === "cursor" ? "conversation_id" : "session_id";
  const stdin = JSON.stringify({ [id]: session, stop_hook_active: active });
  const { stdout, stderr } = await stopHook({ harness, stdin, cwd: dir, env: ENV }, runner);
  expect(stderr).toBe("");
  const answer = JSON.parse(stdout === "" ? "{}" : stdout) as Record<string, string>;
  return answer.reason ?? answer.followup_message ?? null;
}

const REMINDER = /`correct` skill[^]*`aletha correct add --class/;

describe("the reminder to reflect", { timeout: 30_000 }, () => {
  it("asks once in a long green session and lets the next stop go", async () => {
    start("long", 61);
    expect(await stop("long")).toMatch(REMINDER);
    expect(await stop("long", green, true)).toBeNull();
    expect(await stop("long")).toBeNull();
    expect(existsSync(join(dir, QUEUE))).toBe(existsSync(join(FIXTURE, QUEUE)));
  });

  it("asks once per session, whatever another session's stops do in between", async () => {
    start("one", 90);
    start("two", 90);
    expect(await stop("one")).toMatch(REMINDER);
    expect(await stop("two")).toMatch(REMINDER);
    expect(await stop("two", red, true)).toContain("gate: RED (x)");
    expect(await stop("one", green, true)).toBeNull();
    expect(await stop("two", green, true)).toBeNull();
  });

  it("asks once and records the stop as green in the ticket's rounds", async () => {
    start("long", 61);
    await stop("long");
    const rounds = readFileSync(join(dir, ".aletha/evidence/7/rounds.jsonl"), "utf8");
    expect(JSON.parse(rounds)).toMatchObject({ verdict: "green", red: [] });
  });

  it("asks once, and a gate that is red after it has all its rounds", async () => {
    start("long", 61);
    await stop("long");
    const held = [];
    for (let round = 0; round < 4; round += 1) held.push(await stop("long", red, true));
    // The same rounds a session without the reminder gets: block, block, hand over, release.
    const plain = [];
    start("plain", 5);
    for (let round = 0; round < 4; round += 1) plain.push(await stop("plain", red, round > 0));
    expect(held).toEqual(plain);
    expect(held[2]).toContain("stop fixing");
    expect(held[3]).toBeNull();
  });

  it("does not ask a short session, nor one whose gate is red", async () => {
    start("short", 59);
    expect(await stop("short")).toBeNull();
    start("long", 61);
    expect(await stop("long", red)).not.toMatch(REMINDER);
  });

  it("does not ask a session without a start record: Cursor's, Codex's or an unknown one", async () => {
    appendFileSync(join(dir, "work.txt"), "work\n");
    for (const harness of ["cursor", "codex", "claude"] as const) {
      expect(await stop("unknown", green, false, harness)).toBeNull();
    }
  });

  it("does not ask without the key, nor off a ticket branch", async () => {
    config();
    start("long", 600);
    expect(await stop("long")).toBeNull();
    config({ reflect: { afterMinutes: 60 } });
    spawnSync("git", ["switch", "-q", "main"], { cwd: dir, env: ENV });
    expect(await stop("long")).toBeNull();
  });
});
