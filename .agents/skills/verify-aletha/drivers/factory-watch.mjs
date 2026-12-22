// Driver of features/factory-watch.md: `aletha factory watch` in a scratch repository against a stub
// of GitHub's API on 127.0.0.1. Contract: ../SKILL.md. The token is a dummy; nothing calls GitHub.
import { join } from "node:path";
import { GithubStub, stubPull } from "../../../../fixtures/factory/github-stub.ts";
import {
  createFactoryRepo,
  gitAtTime,
  writeFactorySnapshot,
} from "../../../../fixtures/factory/repo.ts";
import { serveGithub } from "../../../../fixtures/factory/server.ts";
import { BIN, DriveFailure, ENV, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["factory/github-stub.ts", "factory/repo.ts", "factory/server.ts"];

const SNAPSHOT = ".snapshot.json";
const WATCH = ["factory", "watch", "--github", SNAPSHOT];

export default async function drive() {
  const cwd = makeTempDir();
  const now = new Date();
  createFactoryRepo({ cwd, env: ENV, now, changes: 25, reverted: 2 });
  writeFactorySnapshot(join(cwd, SNAPSHOT), now);
  const tip = gitAtTime(["rev-parse", "HEAD"], { cwd, env: ENV, at: now });
  const github = new GithubStub(tip);
  const armed = { armed: true, mergeState: "BLOCKED" };
  github.add(stubPull(7, armed), stubPull(8), stubPull(9, armed));
  const stub = await serveGithub(github, BIN, ENV);
  try {
    await stub.run(cwd, {
      label: "2 of 25 changes were reverted: a dry run names what it would switch off",
      args: [...WATCH, "--dry-run"],
      exit: 0,
      includes: ["disarm #7: dry run", "disarm #9: dry run", "the demotion rule holds"],
    });
    stub.expectDone([], []);

    await stub.run(cwd, {
      label: "every armed pull request is disarmed, then one issue says why",
      args: WATCH,
      exit: 0,
      includes: ["disarm #7: the demotion rule holds", "issue aletha-demotion: #901"],
    });
    const writes = ["disarm #7", "disarm #9", "issue #901 aletha-demotion"];
    const log = [
      "watch disarm #7 done",
      "watch disarm #9 done",
      `watch notify ${tip} intended`,
      `watch notify ${tip} done`,
    ];
    stub.expectDone(writes, log);
    const [issue] = github.issues;
    console.log(`the issue:\n${issue.body}`);
    if (!issue.body.includes("`revert_rate` is 0.0800")) throw new DriveFailure("no revert rate");

    await stub.run(cwd, {
      label: "a second run changes nothing",
      args: WATCH,
      exit: 0,
      includes: [],
    });
    stub.expectDone(writes, log);

    await stub.run(cwd, {
      label: "the merge run agrees, and stops for the open issue too",
      args: ["factory", "merge", "--github", SNAPSHOT, "--pr", "8"],
      exit: 0,
      includes: ["wait #8: switched off until a person closes #901; the demotion rule holds"],
    });

    writeFactorySnapshot(join(cwd, SNAPSHOT), now, { hoursOld: 72 });
    await stub.run(cwd, {
      label: "without a current snapshot nothing is judged, and it says so",
      args: WATCH,
      exit: 1,
      includes: ["the level was not judged: the snapshot was fetched"],
    });
    stub.expectDone(writes, log);
  } finally {
    await stub.stop();
  }
}
