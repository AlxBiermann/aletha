// A scene whose main line is red: a green commit, one more change that broke it, a bare remote, and the
// result file of the post-merge run. For the tests of `aletha factory revert`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { initScratchGit } from "../git/scratch.ts";
import { scene, tempDir } from "./context.ts";
import { stubPull } from "./github-stub.ts";
import { commitFiles, gitAtTime } from "./repo.ts";

export const RESULT = "result.json";

/** A scene with a bare remote; `land` merges one more change, as pull request #30, on both. */
export function mainLine(files: Record<string, string> = { "src/part-1.ts": "broken\n" }) {
  const run = scene({ changes: 3, snapshot: null });
  const remote = tempDir();
  const git = (cwd: string, ...args: string[]) =>
    gitAtTime(args, { cwd, env: run.env, at: run.context.now() });
  initScratchGit({ cwd: remote, env: run.env, bare: true, quiet: true, branch: "main" });
  git(run.cwd, "remote", "add", "origin", remote);
  const green = run.github.tip;
  run.github.statuses.set(green, [{ context: "aletha/main-line", state: "success" }]);
  const land = (subject: string, change: Record<string, string>) => {
    const commit = commitFiles([subject], change, { ...run, at: run.context.now() });
    git(run.cwd, "push", "-q", "origin", "main");
    run.github.tip = commit;
    return commit;
  };
  const commit = land("Break the shop (#30)", files);
  run.github.add(stubPull(30, { state: "MERGED", mergeCommit: commit, issues: [12] }));
  // GitHub's squash: the branch's tree as one commit on the main line, in the caller's words.
  run.github.onMerge = (pull, title, message) => {
    const work = tempDir();
    git(work, "clone", "-q", remote, ".");
    git(work, "merge", "-q", "--squash", `origin/${pull.headRef}`);
    git(work, "commit", "-q", "-m", title, "-m", message);
    git(work, "push", "-q", "origin", "main");
    return git(work, "rev-parse", "HEAD");
  };
  // The stub learns the head from the remote, as GitHub does.
  const { fetch } = run.context;
  run.context.fetch = (url, init) => {
    for (const pull of run.github.pulls.values()) {
      if (pull.state !== "OPEN" || !pull.headRef.startsWith("aletha/")) continue;
      pull.head = git(remote, "rev-parse", `refs/heads/${pull.headRef}`);
    }
    return fetch(url, init);
  };
  return { ...run, git, remote, green, commit, land };
}
export function measured(
  run: { readonly cwd: string },
  commit: string,
  runs = ["fail", "fail"],
  redSince = "09:58:00.000",
) {
  const steps = [{ id: "drive:cart", runs }];
  const since = runs[0] === "fail" ? `2026-12-22T${redSince}Z` : null;
  const result = { schema: 1, run: "local", commit, redSince: since, steps };
  writeFileSync(join(run.cwd, RESULT), JSON.stringify(result));
}
