import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { stopHook } from "./stop.ts";

it(
  "a blocked task lets hook stop --local end a red session until Ready",
  { timeout: 30_000 },
  async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "aletha-blocked-hook-")));
    try {
      const cwd = join(home, "app");
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        ALETHA_HOME: join(home, "local"),
        CLAUDE_CONFIG_DIR: join(home, ".claude"),
        GIT_CONFIG_NOSYSTEM: "1",
      };
      initScratchGit({ cwd: home, target: cwd, env, branch: "main", quiet: true });
      writeFileSync(join(cwd, "package.json"), '{"name":"app"}\n');
      execFileSync("git", ["add", "package.json"], { cwd, env });
      execFileSync(
        "git",
        ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base"],
        { cwd, env },
      );
      const cli = (...args: string[]) => runCli(args, { cwd, env });
      expect(cli("init", "--local", "--harness", "claude")).toMatchObject({ status: 0 });
      const file = join(home, "task.md");
      writeFileSync(
        file,
        `# Choose a format
## Goal
Export the report.
## Proof criteria
- [ ] **P1** The file opens.
## Scope
- \`report.csv\`
## Blocked by
none
## Playbook
feature
`,
      );
      expect(cli("task", "new", file, "--status", "Ready").status).toBe(0);
      expect(cli("task", "start", "1").status).toBe(0);
      // Without a verify skill the freshly installed feature-map row is red.
      const stop = () => stopHook({ cwd, env, harness: "claude", stdin: "{}", local: true });
      const red = await stop();
      expect(red.stdout).toContain("gate: RED");
      expect(red.stdout).toContain("aletha task block 1");
      expect(cli("task", "block", "1", "CSV or TSV?").status).toBe(0);
      expect(await stop()).toEqual({ stdout: "", stderr: "" });
      expect(cli("task", "set", "1", "--status", "Ready").status).toBe(0);
      const held = await stop();
      expect(JSON.parse(held.stdout)).toMatchObject({ decision: "block" });
      expect(held.stdout).toContain("gate: RED");
      // An interrupted answer can leave a stale marker after the record became Ready.
      const folder = cli("local", "path").stdout.trim();
      expect(folder.startsWith(`${env.ALETHA_HOME}/`)).toBe(true);
      writeFileSync(join(folder, ".aletha/.cache/blocked-1"), "");
      expect(cli("task", "start", "1").status).toBe(0);
      expect((await stop()).stdout).toContain("gate: RED");
      expect(existsSync(join(cwd, ".aletha"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
