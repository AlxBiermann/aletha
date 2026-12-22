// A temp repository with the stub of its GitHub, and the context a factory command runs in there.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubStub } from "./github-stub.ts";
import { createFactoryRepo, gitAtTime, writeFactorySnapshot } from "./repo.ts";
import type { FactoryRepo } from "./repo.ts";

export const TOKEN = "test-token-91ac";
export const SNAPSHOT = ".snapshot.json";

type Scenario = Partial<Omit<FactoryRepo, "cwd" | "env">> & {
  readonly snapshot?: Parameters<typeof writeFactorySnapshot>[2] | null;
};

const temps: string[] = [];

/** Removes every repository `scene` made. */
export function removeScenes(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-factory-scene-")));
  temps.push(dir);
  return dir;
}

export function scene(options: Scenario = {}) {
  const cwd = tempDir();
  const start = options.now ?? new Date("2026-12-22T10:00:00Z");
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" };
  const commits = createFactoryRepo({ ...options, cwd, env, now: start });
  if (options.snapshot !== null) writeFactorySnapshot(join(cwd, SNAPSHOT), start, options.snapshot);
  const github = new GithubStub(gitAtTime(["rev-parse", "HEAD"], { cwd, env, at: start }));
  const out: string[] = [];
  const err: string[] = [];
  const clock = { now: start.getTime() };
  const context = {
    cwd,
    env: { ...env, GITHUB_TOKEN: TOKEN } as NodeJS.ProcessEnv,
    fetch: (url: URL, init: RequestInit) => {
      if (new Headers(init.headers).get("authorization") !== `Bearer ${TOKEN}`) {
        throw new Error(`${url.pathname}: a request without the token`);
      }
      const text = typeof init.body === "string" ? init.body : null;
      const answer = github.answer(init.method ?? "GET", url, text);
      if (answer === null) return Promise.reject(new Error("socket hang up"));
      return Promise.resolve(Response.json(answer.json, { status: answer.status }));
    },
    now: () => new Date(clock.now),
    /** Waiting takes no time but moves the clock. */
    wait: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
    log: (line: string) => void out.push(line),
    error: (line: string) => void err.push(line),
  };
  return { cwd, env, commits, github, context, out, err, clock };
}
