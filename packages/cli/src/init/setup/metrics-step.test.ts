import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { METRICS_WORKFLOW_PATH } from "@aletha/core";
import { afterEach, expect, it } from "vitest";
import { initScratchGit } from "../../testing/index.ts";
import { runInit } from "./run.ts";

// Git variables of a calling hook (GIT_DIR) would point git at this repository.
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** An npm repository, with a workflow of its own when `actions`. */
function repo(actions: boolean): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-metrics-step-")));
  dirs.push(dir);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }));
  writeFileSync(join(dir, "package-lock.json"), "{}");
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  if (actions) writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  return dir;
}

const COMMAND = "metrics workflow --cli 'npx aletha' --install 'npm ci --ignore-scripts'";
const next = (root: string) =>
  runInit({ root, repo: "acme/shop", harness: "codex" }).out.join("\n");

it("names the daily metrics workflow on GitHub Actions, writes none, and stops once it is there", () => {
  const dir = repo(true);
  expect(next(dir)).toContain(
    `save this workflow as ${METRICS_WORKFLOW_PATH}:\n   npx aletha ${COMMAND}\n`,
  );
  expect(existsSync(join(dir, METRICS_WORKFLOW_PATH))).toBe(false);
  writeFileSync(join(dir, METRICS_WORKFLOW_PATH), "name: aletha-metrics\n");
  expect(next(dir)).not.toContain("metrics workflow");
});

it("does not name it for a repository without GitHub Actions", () => {
  expect(next(repo(false))).not.toContain("metrics workflow");
});
