// Driver of features/cockpit-queue.md: `aletha cockpit queue` in a clone with open pull requests
// (fixtures/cockpit/scene.ts). Contract: ../SKILL.md. The proofs' change keys are the ones the real
// `aletha evidence run` records on each branch. Offline.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { SCENE_DAY, buildScene, recordedKey } from "../../../../fixtures/cockpit/scene.ts";
import { ENV, aletha, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["cockpit/gate.json", "cockpit/scene.ts", "cockpit/policy.json"];

const PULLS = "https://github.com/acme/widgets/pull";

export default function drive() {
  const dir = makeTempDir();
  buildScene({ dir, env: ENV, keyOf: recordedKey(aletha) });
  const args = ["cockpit", "queue", "--on", SCENE_DAY];
  expectExact({
    label:
      "the queue: a revert first, then ready ones by age, then one that waits for its author; a draft and an automatic one stay out",
    args,
    cwd: dir,
    exit: 0,
    out: `${[
      "acme/widgets, fetched 2026-12-21T08:00:00Z: 7 of 9 open pull requests wait for a person",
      `#14 [holds up the main line: takes a change on main back] outside agentPaths: login.txt | missing: there is no evidence at this head (and 1 more) | ${PULLS}/14`,
      `#11 [ready] outside agentPaths: README.md | judge on evidence, 2 of 2 proofs passed | ${PULLS}/11`,
      `#13 [ready] protected: src/migrations/0002_orders.sql | missing: needs a look at the diff: src/migrations/0002_orders.sql | ${PULLS}/13`,
      `#16 [ready] outside agentPaths: notes.txt | judge on evidence, 1 of 1 proofs passed | ${PULLS}/16`,
      `#17 [ready] ticket #117 was written by someone without write access | missing: this clone lacks the head, so its evidence was not compared: git fetch origin main pull/17/head | ${PULLS}/17`,
      `#19 [ready] outside agentPaths: index.html | missing: there is no evidence at this head (and 1 more) | ${PULLS}/19`,
      `#12 [waits for its author] outside agentPaths: tools.txt | missing: P1 is stale: it ran on another change than this head's (and 2 more), 2 review threads unresolved | ${PULLS}/12`,
      "to compare every head with its evidence: git fetch origin main pull/17/head pull/18/head",
    ].join("\n")}\n`,
  });
  expectRun({
    label: "the same as JSON, with everything #12 misses",
    args: [...args, "--format", "json"],
    cwd: dir,
    exit: 0,
    includes: [
      '"P1 is stale: it ran on another change than this head\'s"',
      '"P2 has no proof"',
      '"red: aletha/guardrails (1 of 4 failed)"',
    ],
  });
  rmSync(join(dir, ".aletha/.cache/cockpit/open.json"));
  expectExact({
    label: "without a snapshot it says how to write one",
    args,
    cwd: dir,
    exit: 1,
    out: "cockpit queue: cannot read .aletha/.cache/cockpit/open.json: no such file\nfix: write it with `aletha cockpit fetch`\n",
  });
}
