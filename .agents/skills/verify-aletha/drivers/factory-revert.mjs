// Driver of features/factory-revert.md: `aletha factory revert` on a scratch repository with a bare
// remote and a stub of GitHub's API on 127.0.0.1. Contract: ../SKILL.md. The token is a dummy;
// nothing calls GitHub.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GithubStub, stubPull } from "../../../../fixtures/factory/github-stub.ts";
import { commitFiles, createFactoryRepo, gitAtTime } from "../../../../fixtures/factory/repo.ts";
import { serveGithub } from "../../../../fixtures/factory/server.ts";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { BIN, DriveFailure, ENV, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["factory/github-stub.ts", "factory/repo.ts", "factory/server.ts"];

const RESULT = "result.json";
const git = (cwd, ...args) => gitAtTime(args, { cwd, env: ENV, at: new Date() });

/** GitHub's squash: the branch's tree as one commit on the main line, in the caller's words. */
function squash(remote, github, title, message) {
  const work = makeTempDir();
  git(work, "clone", "-q", remote, "clone");
  const clone = join(work, "clone");
  git(clone, "merge", "-q", "--squash", `origin/${github.headRef}`);
  git(clone, "commit", "-q", "-m", title, "-m", message);
  git(clone, "push", "-q", "origin", "main");
  return git(clone, "rev-parse", "HEAD");
}

function measured(cwd, commit, runs) {
  const redSince = runs[0] === "fail" ? new Date(Date.now() - 90_000).toISOString() : null;
  const steps = [{ id: "drive:cart", runs }];
  const result = { schema: 1, run: "4711.1", commit, redSince, steps };
  writeFileSync(join(cwd, RESULT), JSON.stringify(result));
}

/** The scratch repository, its bare remote, and the stub that learns a new branch from the remote. */
function mainLine() {
  const cwd = makeTempDir();
  const now = new Date();
  const place = { cwd, env: ENV, at: now };
  createFactoryRepo({ cwd, env: ENV, now, changes: 3 });
  const remote = makeTempDir();
  initScratchGit({ cwd: remote, env: ENV, bare: true, quiet: true, branch: "main" });
  git(cwd, "remote", "add", "origin", remote);
  const github = new GithubStub(git(cwd, "rev-parse", "HEAD"));
  const land = (number, title, files) => {
    const commit = commitFiles([`${title} (#${number})`], files, place);
    git(cwd, "push", "-q", "origin", "main");
    github.add(stubPull(number, { title, state: "MERGED", mergeCommit: commit, issues: [12] }));
    github.tip = commit;
    return commit;
  };
  github.onMerge = (pull, title, message) => squash(remote, pull, title, message);
  const answer = github.answer.bind(github);
  github.answer = (method, url, text) => {
    for (const pull of github.pulls.values()) {
      if (pull.state !== "OPEN" || !pull.headRef.startsWith("aletha/")) continue;
      pull.head = git(remote, "rev-parse", `refs/heads/${pull.headRef}`);
    }
    return answer(method, url, text);
  };
  return { cwd, remote, github, land };
}

export default async function drive() {
  const { cwd, github, land } = mainLine();
  const stub = await serveGithub(github, { bin: BIN, env: ENV, Failure: DriveFailure });
  const revert = (commit, ...more) => [
    ...["factory", "revert", "--commit", commit, "--results", RESULT],
    ...more,
  ];
  try {
    const green = land(30, "Add a cart", { "src/cart.ts": "export const cart = 1;\n" });
    measured(cwd, green, ["pass"]);
    await stub.run(cwd, {
      label: "a green commit is recorded, nothing is reverted",
      args: revert(green),
      exit: 0,
      includes: ["nothing to revert: the main line is green"],
    });
    stub.expectDone([], []);

    const broken = land(31, "Break the cart", { "src/cart.ts": "broken\n" });
    measured(cwd, broken, ["fail", "fail"]);
    await stub.run(cwd, {
      label: "the next one is red twice: reverted by one pull request, with the minutes",
      args: revert(broken),
      exit: 0,
      includes: [
        `reverted ${broken} by #901, `,
        "minutes after the first red result",
        "#31 went back",
      ],
    });
    const writes = [
      `open #901 from aletha/revert-${broken.slice(0, 7)}`,
      "merge #901 squash",
      "comment on #31",
    ];
    const log = [
      `revert revert ${broken} intended`,
      `revert open-pr ${broken} intended`,
      `revert open-pr ${broken} done`,
      `revert revert ${broken} done`,
    ];
    stub.expectDone(writes, log);
    console.log(`the comment on #31:\n${github.comments.get(31)[0]}`);

    git(cwd, "pull", "-q", "--ff-only", "origin", "main");
    await stub.run(cwd, {
      label: "K-2 counts it: the change is reverted by that commit",
      args: ["metrics", "changes", "--ref", "HEAD", "--format", "csv"],
      exit: 0,
      includes: [`,${broken},31,change,no,,no,${github.tip},`, `,${github.tip},901,revert,`],
    });

    await stub.run(cwd, {
      label: "a second call for the same commit reverts nothing",
      args: revert(broken),
      exit: 0,
      includes: ["nothing to revert: it was already reverted by "],
    });
    stub.expectDone(writes, log);

    const migration = land(32, "Drop a table", { "db/migrations/7.sql": "drop table carts;\n" });
    github.statuses.set(github.pull(901).mergeCommit, [
      { context: "aletha/main-line", state: "success" },
    ]);
    measured(cwd, migration, ["fail", "fail"]);
    await stub.run(cwd, {
      label: "a migration goes to a person, in one issue",
      args: revert(migration),
      exit: 1,
      includes: ["a person decides: it touches migrations", "issue main-red: #902"],
    });

    measured(cwd, broken, ["fail", "fail"]);
    await stub.run(cwd, {
      label: "a result of another commit is refused before any request",
      args: revert(migration),
      exit: 1,
      includes: ["the result file is not this run's: it measured "],
    });

    rmSync(join(cwd, RESULT));
    await stub.run(cwd, {
      label: "no result file is not measured, never red",
      args: revert(migration, "--dry-run"),
      exit: 1,
      includes: ["a person decides: the commit was not measured"],
    });
    const [issue, ...others] = github.issues;
    console.log(`the issue:\n${issue.body}`);
    if (others.length > 0) throw new DriveFailure("more than one issue");
  } finally {
    await stub.stop();
  }
}
