// Driver of features/cockpit-sample.md: `aletha cockpit sample`, `sample record` and
// `sample --status` over a small merged history. Contract: ../SKILL.md. Offline; commit dates and
// the day of the draw are fixed, so the draw is the same in every run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DriveFailure,
  OWNER_MARKER,
  aletha,
  commitAt,
  expectExact,
  expectRun,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [];

const DAY = "2026-12-21";
const SAMPLES = ".aletha/samples.jsonl";
const SNAPSHOT = ".aletha/.cache/metrics/github.json";

function write(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

/**
 * Merges #12 to #20 on the days 12 to 20 of December; a person who may write approved #15 as merged,
 * and #16 got an approval by an account that may not write.
 */
function history(dir) {
  initRepo(dir, [OWNER_MARKER, ".aletha/"]);
  commitAt(dir, "start", "2026-12-01T10:00:00Z", { "a.txt": "a\n" });
  const pulls = [];
  for (let number = 12; number <= 20; number += 1) {
    const mergedAt = `2026-12-${number}T10:00:00Z`;
    const files = { [`${number}.txt`]: "x\n" };
    const mergeCommit = commitAt(dir, `change (#${number})`, mergedAt, files);
    const approval = {
      state: "APPROVED",
      submittedAt: "2026-12-14T10:00:00Z",
      kind: "diff",
      mayWrite: number === 15,
      onMergedHead: true,
    };
    pulls.push({
      number,
      headRefName: `topic/${number}`,
      headSha: "a".repeat(40),
      createdAt: "2026-12-11T10:00:00Z",
      mergedAt,
      mergeCommit,
      firstCommitAt: null,
      review: { mergedBy: "bot", approvals: number === 15 || number === 16 ? [approval] : [] },
    });
  }
  const snapshot = {
    schema: 1,
    repo: "acme/widgets",
    since: "2026-12-01",
    fetchedAt: `${DAY}T08:00:00Z`,
    pulls,
    runs: [],
  };
  write(dir, SNAPSHOT, JSON.stringify(snapshot));
  return pulls.find(({ number }) => number === 15).mergeCommit;
}

export default function drive() {
  const dir = makeTempDir();
  const approved = history(dir);
  const args = ["cockpit", "sample", "--on", DAY];
  expectRun({
    label: "the draw of a day: three of the changes of the seven days before it nobody approved",
    args,
    cwd: dir,
    exit: 0,
    includes: [
      `sample of ${DAY}: 3 of 6 changes merged 2026-12-14 to 2026-12-20 without an approval that counts`,
    ],
  });
  const { out } = aletha(args, dir);
  const drawn = out.match(/^[0-9a-f]{40}/gm) ?? [];
  if (drawn.length !== 3 || drawn.includes(approved)) {
    throw new DriveFailure(`expected three commits without the approved one, got ${drawn}`);
  }
  expectExact({ label: "a second run prints the same draw", args, cwd: dir, exit: 0, out });

  const record = (commit, ...more) => ["cockpit", "sample", "record", commit, "--on", DAY, ...more];
  expectRun({
    label: "an outcome is recorded",
    args: record(drawn[0], "--outcome", "ok"),
    cwd: dir,
    exit: 0,
    includes: [`recorded ok for ${drawn[0]}`, SAMPLES],
  });
  expectRun({
    label: "a finding prints the line that queues it as a correction",
    args: record(drawn[1], "--outcome", "finding", "--note", "the greeting is empty"),
    cwd: dir,
    exit: 0,
    includes: [
      `aletha correct add --class unclassified --source 'https://github.com/acme/widgets/commit/${drawn[1]}' --note 'the greeting is empty'`,
    ],
  });
  const written = readFileSync(join(dir, SAMPLES), "utf8");
  expectRun({
    label: "a second outcome for the same change is refused",
    args: record(drawn[0], "--outcome", "finding", "--note", "after all"),
    cwd: dir,
    exit: 1,
    includes: [`${drawn[0]} was reviewed on `, "nothing written"],
  });
  expectRun({
    label: "a finding without a note is refused",
    args: record(drawn[2], "--outcome", "finding"),
    cwd: dir,
    exit: 1,
    includes: ['a finding needs --note "<sentence>"'],
  });
  expectRun({
    label: "a commit that was not drawn is refused",
    args: record(approved, "--outcome", "ok"),
    cwd: dir,
    exit: 1,
    includes: [`"${approved}" is not in the sample of ${DAY}; nothing written`],
  });
  if (!existsSync(join(dir, SAMPLES)) || readFileSync(join(dir, SAMPLES), "utf8") !== written) {
    throw new DriveFailure(`a refused outcome changed ${SAMPLES}`);
  }
  expectExact({
    label: "the status counts them",
    args: [...args, "--status"],
    cwd: dir,
    exit: 0,
    out: "samples: 3 drawn, 2 reviewed, 1 open; 1 of 2 with a finding (0.5000)\n",
  });
}
