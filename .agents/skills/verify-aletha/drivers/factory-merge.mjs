// Driver of features/factory-merge.md: `aletha factory merge` in a scratch repository against a stub
// of GitHub's API on 127.0.0.1. Contract: ../SKILL.md. The token is a dummy; nothing calls GitHub.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { GithubStub, stubPull } from "../../../../fixtures/factory/github-stub.ts";
import {
  commitFiles,
  createFactoryRepo,
  factoryPolicy,
  gitAtTime,
  writeFactorySnapshot,
} from "../../../../fixtures/factory/repo.ts";
import { serveGithub } from "../../../../fixtures/factory/server.ts";
import { BIN, ENV, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["factory/github-stub.ts", "factory/repo.ts", "factory/server.ts"];

const SNAPSHOT = ".snapshot.json";
const MERGE = ["factory", "merge", "--github", SNAPSHOT];

export default async function drive() {
  const cwd = makeTempDir();
  const now = new Date();
  const place = { cwd, env: ENV, at: now };
  createFactoryRepo({ cwd, env: ENV, now });
  writeFactorySnapshot(join(cwd, SNAPSHOT), now);
  const head = () => gitAtTime(["rev-parse", "HEAD"], place);
  const github = new GithubStub(head());
  github.add(
    stubPull(7),
    stubPull(8, { files: [{ filename: "src/auth/login.ts" }], threads: [false] }),
    stubPull(9, { mergeState: "BLOCKED" }),
  );
  const stub = await serveGithub(github, BIN, ENV);
  const reasons =
    "wait #8: never automatic (auth): src/auth/login.ts; 1 review thread(s) are open\n";
  try {
    await stub.run(cwd, {
      label: "a dry run names what would merge and every reason against the rest",
      args: [...MERGE, "--dry-run"],
      exit: 0,
      includes: [
        "merge #7: dry run, would merge\n",
        reasons,
        "wait #9: GitHub does not merge it now",
      ],
    });
    stub.expectDone([], []);

    await stub.run(cwd, {
      label: "a real run merges that one at its head and records it before and after",
      args: MERGE,
      exit: 0,
      includes: ["merge #7: ", reasons],
    });
    const merged = ["merge merge #7 intended", "merge merge #7 done"];
    stub.expectDone(["merge #7 squash"], merged);

    github.add(stubPull(10));
    await stub.run(cwd, {
      label: "the checkout is behind now: nothing merges from it",
      args: MERGE,
      exit: 0,
      includes: ["wait #10: the default branch moved since the checkout"],
    });

    const native = { ...factoryPolicy, autoMerge: { ...factoryPolicy.autoMerge, mode: "native" } };
    commitFiles(["native mode"], { ".aletha/policy.json": JSON.stringify(native) }, place);
    github.tip = head();
    github.pull(10).state = "CLOSED";
    await stub.run(cwd, {
      label: "in native mode GitHub's auto-merge is armed while a rule waits",
      args: [...MERGE, "--pr", "9"],
      exit: 0,
      includes: ["merge #9: armed"],
    });
    const armed = [...merged, "merge arm #9 intended", "merge arm #9 done"];
    stub.expectDone(["merge #7 squash", "arm #9"], armed);

    writeFactorySnapshot(join(cwd, SNAPSHOT), now, { hoursOld: 72 });
    await stub.run(cwd, {
      label: "with a snapshot of three days ago the level is unknown: what it armed is disarmed",
      args: MERGE,
      exit: 0,
      includes: ["wait #9: the level was not evaluated", "more than two days ago", "; disarmed\n"],
    });
    const writes = ["merge #7 squash", "arm #9", "disarm #9"];
    stub.expectDone(writes, [...armed, "merge disarm #9 done"]);

    writeFileSync(join(cwd, ".aletha/automations.json"), "{");
    await stub.run(cwd, {
      label: "rules nobody merged are not judged by",
      args: MERGE,
      exit: 1,
      includes: ["differs from the checked-out commit; only merged rules count"],
    });
    commitFiles(["break the file"], {}, place);
    await stub.run(cwd, {
      label: "an automations file that cannot be read is a refusal, never off",
      args: MERGE,
      exit: 1,
      includes: ["automations invalid: .aletha/automations.json"],
    });
    stub.expectDone(writes, [...armed, "merge disarm #9 done"]);
  } finally {
    await stub.stop();
  }
}
