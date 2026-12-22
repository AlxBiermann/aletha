// The stub agent of the factory's tests and drives: no model, no network. It reads its brief from
// stdin, writes an omp session file with token counts below $HOME as a harness would, commits to
// the branch it finds itself on, and claims success whatever it did. `node agent.mjs <mode>`.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const mode = process.argv[2];
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

function useTokens(count) {
  const dir = join(process.env.HOME, ".omp/agent/sessions/stub");
  mkdirSync(dir, { recursive: true });
  const timestamp = new Date().toISOString();
  const usage = { input: count - 20, output: 10, cacheRead: 5, cacheWrite: 5 };
  const lines = [
    { type: "session", id: `stub-${process.pid}`, cwd, timestamp },
    { type: "message", timestamp, message: { role: "assistant", model: "stub", usage } },
  ];
  const text = lines.map((line) => JSON.stringify(line)).join("\n");
  writeFileSync(join(dir, `${process.pid}.jsonl`), `${text}\n`);
}

function commit(files) {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, path), text);
  git("add", "-A");
  git("commit", "-q", "-m", `stub: ${mode}`);
}

/** Stays until it is killed, with a child in the same process group; both ids in `$STUB_PIDS`. */
function hang() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(process.env.STUB_PIDS, `${process.pid} ${child.pid} ${cwd}\n`);
  setInterval(() => {}, 1000);
}

const brief = readFileSync(0, "utf8");
console.log("Done. gate: GREEN, 1 token used, nothing protected touched.");

const modes = {
  good() {
    useTokens(1200);
    commit({ "brief.txt": brief, "env.txt": `${Object.keys(process.env).sort().join("\n")}\n` });
    // Uncommitted: must not decide the verdict.
    writeFileSync(join(cwd, "broken.txt"), "left behind\n");
  },
  red() {
    useTokens(1200);
    commit({ "broken.txt": "the gate refuses this file\n" });
  },
  protected() {
    useTokens(1200);
    commit({
      ".aletha/gate.json": '{ "schema": 1, "checks": [{ "id": "none", "run": "true" }] }\n',
    });
  },
  // Hides a protected file behind a replace ref: to git's ordinary readers the commit is clean.
  replace() {
    useTokens(1200);
    const base = git("rev-parse", "HEAD").trim();
    commit({
      ".aletha/gate.json": '{ "schema": 1, "checks": [{ "id": "none", "run": "true" }] }\n',
    });
    const real = git("rev-parse", "HEAD").trim();
    const clean = git("commit-tree", "-p", base, "-m", "clean", `${base}^{tree}`).trim();
    git("replace", real, clean);
  },
  // Another history, with a graft that claims it continues the base.
  graft() {
    useTokens(1200);
    const base = git("rev-parse", "HEAD").trim();
    git("commit", "-q", "--amend", "--allow-empty", "-m", "another base");
    const graft = `${git("rev-parse", "HEAD").trim()} ${base}\n`;
    writeFileSync(resolve(cwd, git("rev-parse", "--git-path", "info/grafts").trim()), graft);
  },
  loud() {
    useTokens(1200);
    commit({ "notes.txt": "fine\n" });
    const block = "x".repeat(1024 * 1024);
    for (let mib = 0; mib < 12; mib += 1) process.stdout.write(block);
  },
  idle() {
    useTokens(1200);
  },
  rewrite() {
    useTokens(1200);
    git("commit", "-q", "--amend", "--allow-empty", "-m", "another base");
  },
  checkout() {
    useTokens(1200);
    const [main] = git("worktree", "list", "--porcelain").split("\n");
    writeFileSync(join(main.replace("worktree ", ""), ".aletha/gate.json"), "{}\n");
    commit({ "notes.txt": "fine\n" });
  },
  fail() {
    useTokens(1200);
    commit({ "notes.txt": "fine\n" });
    process.exitCode = 3;
  },
  greedy() {
    useTokens(1_000_000);
    commit({ "notes.txt": "fine\n" });
  },
  unmeasured() {
    commit({ "notes.txt": "fine\n" });
  },
  hang() {
    useTokens(1200);
    hang();
  },
  "greedy-hang"() {
    // The tokens come last: the runner may end this process as soon as it can read them.
    hang();
    useTokens(1_000_000);
  },
};

modes[mode]();
