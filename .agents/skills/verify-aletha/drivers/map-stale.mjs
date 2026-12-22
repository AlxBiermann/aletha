// Driver of features/map-stale.md: `aletha map stale`. Contract: ../SKILL.md.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  OWNER_MARKER,
  aletha,
  commitAt,
  copyFixture,
  expectExact,
  initRepo,
} from "../scripts/drive.mjs";

const FEATURES = ".agents/skills/verify-demo/features";
const MAP = `${FEATURES}/greet.md`;
const COVERED = "src/greet/index.js";
const UNCOVERED = "src/other.js";
const FIX = "fix: drive each stale feature again, correct its map and set `last_verified`";

export const fixtures = [
  `feature-map/repo/${MAP}`,
  `feature-map/repo/${COVERED}`,
  `feature-map/repo/${UNCOVERED}`,
];

/** The map `text` with its frontmatter key `key` set to `value`. */
function withKey(text, key, value) {
  const line = new RegExp(`^${key}: .*$`, "m");
  if (!line.test(text)) throw new DriveFailure(`the fixture's map has no ${key}`);
  return text.replace(line, `${key}: ${value}`);
}

const short = (sha) => sha.slice(0, 12);

export default function drive() {
  const repo = copyFixture("feature-map/repo");
  initRepo(repo, [OWNER_MARKER]);
  const change = (path, date) => {
    appendFileSync(join(repo, path), "// changed\n");
    return commitAt(repo, `feat: change ${path}`, date, {});
  };
  const original = readFileSync(join(repo, MAP), "utf8");
  const map = withKey(original, "last_verified", "2026-12-01");

  commitAt(repo, "chore: root", "2026-12-01T08:00:00Z", { [MAP]: original });
  change(COVERED, "2026-12-01T09:00:00Z");
  const verified = commitAt(repo, "docs: verify greet", "2026-12-01T10:00:00Z", { [MAP]: map });
  const other = change(UNCOVERED, "2026-12-01T11:00:00Z");
  expectExact({
    label: "a covered change before the verifying commit and an uncovered one after it: not stale",
    args: ["map", "stale"],
    cwd: repo,
    exit: 0,
    out: `map stale: 0 of 1 verified map stale at ${short(other)} 2026-12-01\n`,
  });

  const same = change(COVERED, "2026-12-01T12:00:00Z");
  const later = change(COVERED, "2026-12-04T09:00:00Z");
  const out = [
    `map stale: 1 of 1 verified map stale at ${short(later)} 2026-12-04`,
    `${MAP}: 1 covered file changed in 2 commits in the 3 days since ${short(verified)} 2026-12-01`,
    `  ${short(same)} 2026-12-01 feat: change ${COVERED}`,
    `  ${short(later)} 2026-12-04 feat: change ${COVERED}`,
    `    ${COVERED}`,
    FIX,
    "",
  ].join("\n");
  expectExact({
    label: "a covered change later on the same day and one three days on: both named, exit 0",
    args: ["map", "stale"],
    cwd: repo,
    exit: 0,
    out,
  });
  const json = aletha(["map", "stale", "--format", "json"], repo);
  const { schema, stale } = JSON.parse(json.out);
  const found = JSON.stringify([schema, stale[0].verified.sha, stale[0].commits.map((c) => c.sha)]);
  console.log(`## --format json holds the same\n$ aletha map stale --format json\n${json.out}`);
  if (json.code !== 0 || found !== JSON.stringify([1, verified, [same, later]])) {
    throw new DriveFailure(`the JSON says ${found}`);
  }
  console.log("ok\n");

  const again = commitAt(repo, "docs: verify greet again", "2026-12-05T09:00:00Z", {
    [MAP]: withKey(map, "last_verified", "2026-12-05"),
  });
  expectExact({
    label: "verified again: not stale",
    args: ["map", "stale"],
    cwd: repo,
    exit: 0,
    out: `map stale: 0 of 1 verified map stale at ${short(again)} 2026-12-05\n`,
  });
  expectExact({
    label: "--ref with the commit before: stale as it was then",
    args: ["map", "stale", "--ref", later],
    cwd: repo,
    exit: 0,
    out,
  });

  const draft = commitAt(repo, "docs: greet is a draft", "2026-12-06T09:00:00Z", {
    [MAP]: withKey(map, "status", "draft"),
    [`${FEATURES}/lost.md`]: map.replace("src/greet/**", "src/lost/**"),
  });
  expectExact({
    label: "a map whose code is gone and a draft, each on a line of its own",
    args: ["map", "stale"],
    cwd: repo,
    exit: 0,
    out: [
      `map stale: 0 of 1 verified map stale at ${short(draft)} 2026-12-06`,
      `${FEATURES}/lost.md: its code is gone: no file matches its covers (src/lost/**)`,
      `${MAP}: status draft, not judged`,
      "fix: correct the covers of a map whose code is gone, or delete it",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "an unknown ref is refused",
    args: ["map", "stale", "--ref", "nope"],
    cwd: repo,
    exit: 1,
    out: 'map stale: unknown ref "nope"; name a branch, tag or commit of this repository\n',
  });
  commitAt(repo, "docs: break greet", "2026-12-07T09:00:00Z", {
    [MAP]: map.replace("## Gotchas", "## Notes"),
  });
  const broken = aletha(["map", "stale"], repo);
  console.log(`## an invalid map is refused, naming it\n$ aletha map stale\n${broken.out}`);
  if (broken.code !== 1 || !broken.out.includes(`${MAP}:`) || broken.out.includes(" stale at ")) {
    throw new DriveFailure(`expected a refusal, got exit ${broken.code}`);
  }
  console.log("exit 1\nok\n");
}
