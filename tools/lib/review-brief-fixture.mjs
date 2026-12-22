// Scratch repositories for the tests of the review subcommands: a base commit that is also
// origin/main, a ticket branch on it, and the real `tools/review.mjs` run against them.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { BASE_REF } from "./bundle.mjs";
import { POLICY_FILE, loadPolicy } from "./policy.mjs";
import { ROOT, run } from "./sh.mjs";

/** The ticket of every scratch branch. */
export const ISSUE = 7;
export const EVIDENCE = `.aletha/evidence/${ISSUE}`;
export const CHECKLIST = ".agents/skills/review-pr/references/checklist.md";

/** The test process's environment without its git and session variables, with a fixed identity. */
function scratchEnv() {
  const inherited = Object.entries(process.env).filter(
    ([key]) => !/^(GIT|GITHUB|GH|ALETHA)_/.test(key),
  );
  const identity = ["AUTHOR", "COMMITTER"].flatMap((role) => [
    [`GIT_${role}_NAME`, "probe"],
    [`GIT_${role}_EMAIL`, "probe@example.invalid"],
  ]);
  return {
    ...Object.fromEntries([...inherited, ...identity]),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

/**
 * A repository whose base commit holds this repo's policy and `files` (path → text), with a ticket
 * branch checked out. `outside` is a folder for files the repository must not hold.
 */
export function scratchBranch(files = {}) {
  const top = mkdtempSync(join(tmpdir(), "aletha-review-brief-"));
  const root = join(top, "repo");
  const env = scratchEnv();
  mkdirSync(root);
  initScratchGit({ cwd: root, env, quiet: true, branch: "main" });
  const git = (...args) => {
    const result = run("git", args, { cwd: root, env, replaceEnv: true });
    if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.out}`);
    return result.stdout;
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "probe");
  };
  const repo = {
    root,
    git,
    write,
    commit,
    outside(name, text) {
      const path = join(top, name);
      writeFileSync(path, text);
      return path;
    },
    /** `node tools/review.mjs <args>` of this checkout: `{ code, stdout, stderr }`. */
    review(...args) {
      const script = join(ROOT, "tools/review.mjs");
      return run(process.execPath, [script, ...args], { cwd: root, env, replaceEnv: true });
    },
    remove: () => rmSync(top, { recursive: true, force: true }),
  };
  write(POLICY_FILE, readFileSync(join(ROOT, POLICY_FILE), "utf8"));
  for (const [path, text] of Object.entries(files)) write(path, text);
  commit();
  git("update-ref", BASE_REF, "HEAD");
  git("switch", "-q", "-c", `${loadPolicy().branchPrefix}${ISSUE}-probe`);
  return repo;
}
