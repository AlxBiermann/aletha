import { execFileSync } from "node:child_process";

interface ScratchGit {
  readonly cwd: string;
  /** The caller's isolated Git environment, without inherited repository variables. */
  readonly env: NodeJS.ProcessEnv;
  /** Absolute or relative to cwd; defaults to cwd itself. */
  readonly target?: string;
  readonly bare?: boolean;
}

interface ScratchInit extends ScratchGit {
  readonly branch?: string;
  readonly quiet?: boolean;
}

/** A clone does not inherit local config. Disable detached maintenance before a copy can race it. */
export function configureScratchGit({ cwd, env, target = ".", bare }: ScratchGit): void {
  // Pin the Git directory: a missing clone inside a checkout must not configure its parent.
  const args = ["-C", target, bare ? "--git-dir=." : "--git-dir=.git", "config", "--local"];
  execFileSync("git", [...args, "gc.auto", "0"], { cwd, env, stdio: "pipe" });
  execFileSync("git", [...args, "maintenance.auto", "false"], { cwd, env, stdio: "pipe" });
}

/** Initialize a scratch repository, letting Git choose the branch unless explicitly requested. */
export function initScratchGit(options: ScratchInit): void {
  const { cwd, env, target = ".", bare, branch, quiet } = options;
  const args = ["init"];
  if (quiet) args.push("-q");
  if (bare) args.push("--bare");
  if (branch !== undefined) args.push("-b", branch);
  execFileSync("git", [...args, "--", target], { cwd, env, stdio: "pipe" });
  configureScratchGit(options);
}
