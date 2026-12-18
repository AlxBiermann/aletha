import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localGateConfig, localPolicy } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localFolder } from "../local/index.ts";
import { initScratchGit, runCli } from "../testing/index.ts";
import { runPr } from "./pr.ts";

const BODY = `# Export CSV
## Goal
Write the complete report.
## Proof criteria
- [ ] **P1** Export works.
- [ ] **P2** Errors are reported.
## Scope
- \`report.txt\`
## Blocked by
none
## Playbook
bugfix
`;
const PULL = "https://example.test/team/report/pull/8";
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A task with a separate local bare repository and a nested base name. */
function setup(done = true, inTree = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-pr-")));
  dirs.push(dir);
  const cwd = join(dir, "app");
  const remote = join(dir, "bare.git");
  mkdirSync(cwd);
  for (const name of Object.keys(process.env))
    if (name.startsWith("GIT_")) vi.stubEnv(name, undefined);
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    ALETHA_HOME: join(dir, "home"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  initScratchGit({ cwd, env, branch: "main", quiet: true });
  initScratchGit({ cwd, env, target: remote, bare: true, branch: "main", quiet: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
      { cwd, env, encoding: "utf8", stdio: "pipe" },
    ).trim();
  git("commit", "--allow-empty", "-qm", "base");
  git("remote", "add", "team", remote);
  const state = join(inTree ? cwd : localFolder(cwd), ".aletha");
  mkdirSync(state, { recursive: true });
  const policy = localPolicy({ base: "refs/remotes/team/release/v1" });
  const configure = (fields: object) => {
    writeFileSync(join(state, "policy.json"), JSON.stringify({ ...policy, ...fields }));
  };
  configure({ board: { repo: "team/report" } });
  writeFileSync(
    join(state, "gate.json"),
    JSON.stringify({ schema: 1, checks: [{ id: "report", run: "test -f report.txt" }] }),
  );
  if (inTree) {
    git("add", ".aletha");
    git("commit", "-qm", "configure tracker");
  }
  git("push", "team", "main:refs/heads/release/v1");
  const cli = (...args: string[]) => {
    const result = runCli(args, { cwd, env });
    expect(result.status, result.output).toBe(0);
    return result.stdout;
  };
  const file = join(dir, "task.md");
  writeFileSync(file, BODY);
  cli("task", "new", file, "--status", "Ready");
  cli("task", "start", "1");
  const branch = git("branch", "--show-current");
  writeFileSync(join(cwd, "report.txt"), "all rows\n");
  git("add", "report.txt");
  git("commit", "-qm", "report");
  cli("evidence", "run", "P1", "exports", "--", "cat report.txt");
  cli(
    "evidence",
    "run",
    "P2",
    "bad input",
    "--expect-exit",
    "1",
    "--expect-output",
    "bad row",
    "--",
    "echo bad row; exit 1",
  );
  if (done) cli("task", "done");
  const record = () => readFileSync(join(state, "tasks/1.json"), "utf8");
  const tip = () =>
    git("--git-dir", remote, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
  return { cwd, env, git, cli, state, remote, configure, branch, record, tip };
}

interface Repo {
  cwd: string;
  branch: string;
  git: (...args: string[]) => string;
  record: () => string;
  tip: () => string;
}
interface Call {
  method: string | undefined;
  url: URL;
  auth: string | null;
  body: unknown;
}
interface Request {
  n?: string;
  options?: Parameters<typeof runPr>[1];
  env?: NodeJS.ProcessEnv;
  list?: unknown;
  response?: Response;
}
async function publish({ cwd }: Repo, request: Request = {}) {
  const calls: Call[] = [];
  const output: string[] = [];
  const code = await runPr(request.n, request.options ?? {}, {
    cwd,
    env: request.env ?? { GH_TOKEN: "local-test" },
    log: (line) => output.push(line),
    error: (line) => output.push(line),
    fetch: (url, init) => {
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
      calls.push({
        method: init.method,
        url,
        auth: new Headers(init.headers).get("authorization"),
        body,
      });
      return Promise.resolve(
        init.method === "GET"
          ? Response.json(request.list ?? [])
          : (request.response ?? Response.json({ html_url: PULL })),
      );
    },
  });
  return { calls, output, code };
}

async function refused(repo: Repo, message: string, request: Request = {}) {
  const before = repo.record();
  const result = await publish(repo, request);
  expect(result.code, result.output.join("\n")).toBe(1);
  expect(result.output).toHaveLength(1);
  expect(result.output[0]).toContain(message);
  expect(result.output[0]).not.toMatch(/[\r\n]/);
  expect(result.calls).toEqual([]);
  expect(repo.tip()).toBe("");
  expect(repo.record()).toBe(before);
  expect(repo.git("for-each-ref", "--format=%(upstream)", `refs/heads/${repo.branch}`)).toBe("");
}

describe("aletha task pr", { timeout: 30_000 }, () => {
  it.each([false, true])(
    "task done requires review despite a same-name tag and task pr publishes a current review (in-tree: %s)",
    async (inTree) => {
      const repo = setup(false, inTree);
      const { cwd, env, cli, state, record } = repo;
      writeFileSync(join(cwd, "export.js"), "export const rows = 1;\n");
      repo.git("tag", repo.branch);
      const checks = localGateConfig({ cli: "aletha" }).checks.filter(
        ({ id }) => id === "evidence" || id === "review",
      );
      writeFileSync(join(state, "gate.json"), JSON.stringify({ schema: 1, checks }));
      repo.git("add", "export.js", ...(inTree ? [".aletha/gate.json"] : []));
      repo.git("commit", "-qm", "export rows");
      const file = join(state, "evidence/1/review.json");
      const refusedDone = () => {
        const result = runCli(["task", "done"], {
          cwd,
          env: { ...env, GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "main" },
        });
        expect(result.status, result.output).toBe(1);
        expect(result.output).toContain("gate: RED (review)");
        expect(result.output).toContain(inTree ? ".aletha/evidence/1/review.json" : file);
        expect(JSON.parse(record())).toMatchObject({ status: "In progress" });
        return result.output;
      };
      expect(refusedDone()).toContain("review-task");
      const review = {
        schema: 1,
        issue: 1,
        reviewer: "second agent",
        changedHash: cli("review", "hash").trim(),
        verdict: "changes-requested",
        findings: [
          {
            severity: "major",
            file: "report.txt",
            line: 1,
            summary: "missing rows",
            resolution: "ticket:#9",
          },
        ],
      };
      const stale = JSON.stringify({ ...review, changedHash: "a".repeat(64) });
      writeFileSync(file, stale);
      expect(refusedDone()).toContain("changedHash is stale");
      writeFileSync(file, JSON.stringify(review));
      expect(cli("task", "done")).toContain("verified: #1");
      expect(JSON.parse(record())).toMatchObject({ status: "Done" });
      expect(cli("review", "check")).toContain("current");
      expect(cli("evidence", "check")).toContain("evidence ok: 2 run(s)");
      expect(cli("task", "done")).toContain("verified: #1");
      writeFileSync(file, "{");
      await refused(repo, "review.json: invalid JSON");
      writeFileSync(file, stale);
      await refused(repo, "review.json: changedHash is stale");
      writeFileSync(file, JSON.stringify(review));
      const result = await publish(repo);
      expect(result.code, result.output.join("\n")).toBe(0);
      expect(cli("review", "hash").trim()).toBe(review.changedHash);
      expect(result.calls[1]?.body).toMatchObject({
        body: expect.stringMatching(
          /## Evidence[\s\S]+## Review[\s\S]+second agent[\s\S]+changes-requested[\s\S]+report.txt:1[\s\S]+missing rows[\s\S]+ticket:#9/,
        ) as unknown,
      });
    },
  );

  it("pushes the verified task and opens a draft pull request with both proof transcripts", async () => {
    const repo = setup();
    const { git, branch, tip, cli, record } = repo;
    const result = await publish(repo, {
      env: {
        GITHUB_TOKEN: "primary",
        GH_TOKEN: "secondary",
        GITHUB_API_URL: "https://example.test/api/v3/",
      },
    });
    expect(result.output).toEqual([`draft pull request: ${PULL}`]);
    expect(result.code).toBe(0);
    expect(tip()).toBe(git("rev-parse", "HEAD"));
    expect(git("rev-parse", "--abbrev-ref", "@{u}")).toBe(`team/${branch}`);
    expect(result.calls.map((c) => [c.method, c.url.href, c.auth])).toEqual([
      [
        "GET",
        `https://example.test/api/v3/repos/team/report/pulls?head=team%3A${encodeURIComponent(branch)}&state=open`,
        "Bearer primary",
      ],
      ["POST", "https://example.test/api/v3/repos/team/report/pulls", "Bearer primary"],
    ]);
    const post = result.calls[1]?.body;
    expect(post).toEqual({
      title: "fix: Export CSV",
      base: "release/v1",
      head: branch,
      draft: true,
      body: expect.any(String) as unknown,
    });
    for (const text of [
      "## Goal",
      "Write the complete report.",
      "## Proof criteria",
      "Errors are reported.",
      "Frozen on",
      "2 proofs, all as expected",
      "all rows",
      "bad row",
      "exit 1, output matches",
      "not on a clean checkout",
    ]) {
      expect(post).toMatchObject({ body: expect.stringContaining(text) as unknown });
    }
    expect(JSON.parse(record())).toMatchObject({ status: "Done", prUrl: PULL });
    cli("task", "set", "1", "--priority", "P0");
    expect(cli("task", "show", "1")).toContain(PULL);
    expect(cli("task", "pr", "--help")).toContain("no secrets");
  });

  it("updates the open pull request with only a replacement body, using explicit overrides", async () => {
    const repo = setup();
    repo.git("remote", "rename", "team", "other");
    repo.configure({ base: "refs/heads/main", board: { repo: "other/name" } });
    const result = await publish(repo, {
      n: "#1",
      options: { remote: "other", repo: "team/report", apiUrl: "http://127.0.0.1:8123" },
      env: { GH_TOKEN: "fallback", GITHUB_API_URL: "bad" },
      list: [{ number: 8, title: "Keep me" }],
    });
    expect(result.output).toEqual([`updated: ${PULL}`]);
    expect(result.code).toBe(0);
    expect(result.calls.map((c) => [c.method, c.url.pathname, c.auth])).toEqual([
      ["GET", "/repos/team/report/pulls", "Bearer fallback"],
      ["PATCH", "/repos/team/report/pulls/8", "Bearer fallback"],
    ]);
    expect(result.calls[1]?.body).toEqual({ body: expect.stringContaining("all rows") as unknown });
    expect(JSON.parse(repo.record())).toMatchObject({ prUrl: PULL });
    expect(repo.tip()).toBe(repo.git("rev-parse", "HEAD"));
  });

  it("infers the repository from the remote URL while pushing only to a local bare path", async () => {
    const repo = setup();
    repo.configure({});
    repo.git("remote", "set-url", "--push", "team", repo.remote);
    repo.git("remote", "set-url", "team", "git@github.com:from/remote.git");
    const result = await publish(repo);
    expect(result.code).toBe(0);
    expect(result.calls[1]?.url.href).toBe("https://api.github.com/repos/from/remote/pulls");
    expect(repo.tip()).toBe(repo.git("rev-parse", "HEAD"));
  });

  it("pr refuses a task not Done, a different branch, detached HEAD and unknown task numbers", async () => {
    const repo = setup(false);
    await refused(repo, "not Done");
    repo.cli("task", "done");
    await refused(repo, "no task #2", { n: "2" });
    await refused(repo, "no task number", { n: "0" });
    repo.git("switch", "-q", "main");
    await refused(repo, "HEAD", { n: "1" });
    await refused(repo, "not on a task branch");
    repo.git("switch", "-q", "--detach");
    await refused(repo, "HEAD", { n: "1" });
  });

  it("pr refuses missing credentials, bad destinations and unsafe API URLs before pushing", async () => {
    const repo = setup();
    await refused(repo, "GITHUB_TOKEN or GH_TOKEN", { env: { GITHUB_TOKEN: " " } });
    await refused(repo, "--repo", { options: { repo: "org/.." } });
    await refused(repo, "plain http", { options: { apiUrl: "http://example.test" } });
    await refused(repo, "GITHUB_API_URL", { env: { GITHUB_API_URL: "bogus" } });
    await refused(repo, "get-url", { options: { remote: "--force" } });
    repo.configure({});
    await refused(repo, "--repo");
    repo.configure({ base: "refs/heads/main" });
    await refused(repo, "--remote");
    repo.configure({ base: "refs/tags/main" });
    await refused(repo, "base must name");
  });

  it("pr refuses dirty, staged or hidden untracked files, stale proofs and recapture without done", async () => {
    const repo = setup();
    const file = join(repo.cwd, "draft");
    repo.git("config", "status.showUntrackedFiles", "no");
    writeFileSync(file, "unfinished\n");
    await refused(repo, "uncommitted");
    repo.git("add", "draft");
    await refused(repo, "uncommitted");
    repo.git("commit", "-qm", "change after done");
    await refused(repo, "stale; run aletha task done again");
    repo.cli("evidence", "rerun");
    await refused(repo, "run aletha task done again");
    repo.cli("task", "done");
    writeFileSync(file, "edited\n");
    await refused(repo, "uncommitted");
  });

  it("pr refuses changed criteria, a replaced transcript and an incomplete bundle", async () => {
    const repo = setup();
    const task = join(repo.state, "tasks/1.md");
    const proofs = join(repo.state, "evidence/1");
    writeFileSync(task, BODY.replace("Export works", "New criterion"));
    await refused(repo, "criteria changed");
    writeFileSync(task, BODY);
    writeFileSync(join(proofs, "P2.txt"), "wrong output");
    await refused(repo, "P2: output does not match");
    writeFileSync(join(proofs, "P2.txt"), "bad row but replaced");
    await refused(repo, "run aletha task done again");
    rmSync(join(proofs, "evidence.json"));
    await refused(repo, "missing P1, P2");
  });

  it("pr refuses a rejected push without forcing, calling the API or saving a URL", async () => {
    const repo = setup();
    const { git, branch, tip } = repo;
    git("switch", "-q", "main");
    git("commit", "--allow-empty", "-qm", "other work");
    git("push", "team", `HEAD:refs/heads/${branch}`);
    const other = tip();
    git("switch", "-q", branch);
    const result = await publish(repo);
    expect(result.code).toBe(1);
    expect(result.output.join(" ")).toMatch(/^task pr: .*?(rejected|non-fast-forward)/);
    expect(result.calls).toEqual([]);
    expect(tip()).toBe(other);
    expect(repo.record()).not.toContain("prUrl");
  });

  it("does not create on malformed lookup, retry failed PATCH or save a failed request", async () => {
    const repo = setup();
    const before = repo.record();
    const bad = await publish(repo, { list: [{}] });
    expect(bad.code).toBe(1);
    expect(bad.calls.map((c) => c.method)).toEqual(["GET"]);
    const failed = await publish(repo, {
      list: [{ number: 8 }],
      response: new Response("error", { status: 503 }),
    });
    expect(failed.output.join(" ")).toMatch(/PATCH .*503/);
    expect(failed.code).toBe(1);
    expect(failed.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(repo.record()).toBe(before);
    expect(existsSync(join(repo.cwd, ".aletha"))).toBe(false);
  });
});
