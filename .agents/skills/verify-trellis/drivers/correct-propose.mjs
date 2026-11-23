// Driver of features/correct-propose.md: `trellis correct propose <file>`. Contract: ../SKILL.md.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  OWNER_MARKER,
  commitAt,
  expectExact,
  gitAt,
  initRepo,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "corrections/proposals/repo/.trellis/corrections.jsonl",
  "corrections/proposals/repo/checks/evidence.mjs",
];

const PR = "https://github.com/acme/widgets/pull";
const ISSUE = "https://github.com/acme/widgets/issues";
const QUEUE = ".trellis/corrections.jsonl";
const FIX =
  'fix: correct the proposal or the queue; the rules are in docs/architecture.md, "Correction loop"';

/** A proposal failing at `commit`; `overrides` replace whole keys. */
function proposal(commit, overrides = {}) {
  return {
    schema: 1,
    class: "missing-evidence",
    level: "test",
    sources: [`${PR}/3`, `${PR}/6`],
    failsAt: { commit, source: `${PR}/3` },
    check: { command: "node checks/evidence.mjs", files: ["checks/evidence.mjs"], setup: null },
    rule: "gate:evidence",
    ...overrides,
  };
}

/** The whole output of a refusal of the proposal `path` for `cls` naming `problems`. */
function refusal(path, cls, problems) {
  return [
    `correct propose: ${path}: ${cls} refused; check not run`,
    ...problems.map((problem) => `  ${problem}`),
    FIX,
    "",
  ].join("\n");
}

/** What must not change: the working tree's status, HEAD, every ref, the queue's bytes. */
function snapshot(dir) {
  return JSON.stringify([
    gitAt(["status", "--porcelain", "--ignored", "--untracked-files=all"], dir, "2026-11-04"),
    gitAt(["for-each-ref", "--format=%(refname) %(objectname)"], dir, "2026-11-04"),
    gitAt(["rev-parse", "HEAD"], dir, "2026-11-04"),
    readFileSync(join(dir, QUEUE), "utf8"),
  ]);
}

/** One `propose` run of the proposal file `name` (written before the snapshot). */
function propose(dir, name, exit, out) {
  expectExact({
    label: name.replace(/\.json$/, "").replaceAll("-", " "),
    args: ["correct", "propose", `.trellis/proposals/${name}`],
    cwd: dir,
    exit,
    out,
  });
}

/** The success line for `cls` with occurrence `labels`, failing at `base`. */
function accepted(cls, labels, base) {
  return `correct propose: ${cls}: ${labels.length} occurrences (${labels.join(", ")}); fails at ${base}, an ancestor of HEAD; check not run yet\n`;
}

const GUARD = {
  class: "guard-parses-shell-loosely",
  sources: [`${ISSUE}/4`, `${ISSUE}/7`],
};

/** Cases the queue decides: `[file name, proposal, exit, whole output]`. */
function queueCases({ base }) {
  const at = (name) => `.trellis/proposals/${name}`;
  const guardFailsAt = { commit: base, source: `${ISSUE}/7` };
  const review = [`${PR}/9#discussion_r101`, `${PR}/9#pullrequestreview-202`];
  return [
    [
      "valid.json",
      proposal(base),
      0,
      accepted("missing-evidence", ["acme/widgets#3", "acme/widgets#6"], base),
    ],
    [
      "source-not-queued.json",
      proposal(base, { sources: [`${PR}/3`, `${PR}/6`, `${PR}/12`] }),
      1,
      refusal(at("source-not-queued.json"), "missing-evidence", [
        `sources.2: ${PR}/12 is the source of no queue entry`,
      ]),
    ],
    [
      "foreign-rule.json",
      proposal(base, { ...GUARD, failsAt: guardFailsAt, rule: "gate:lint" }),
      1,
      refusal(at("foreign-rule.json"), GUARD.class, [
        `class: ${GUARD.class} is enforced already: the entry from ${ISSUE}/4 has rule "hook:command-guard", not null or the proposal's "gate:lint"`,
      ]),
    ],
    [
      "same-rule.json",
      proposal(base, { ...GUARD, failsAt: guardFailsAt, rule: "hook:command-guard" }),
      0,
      accepted(GUARD.class, ["acme/widgets#4", "acme/widgets#7"], base),
    ],
    [
      "one-pull-request.json",
      proposal(base, {
        class: "wrong-layer",
        level: "architecture",
        sources: review,
        failsAt: { commit: base, source: review[0] },
      }),
      1,
      refusal(at("one-pull-request.json"), "wrong-layer", [
        "sources: 1 occurrence (acme/widgets#9) of wrong-layer in the queue; a proposal needs at least 2 distinct occurrences (sources of one issue, pull request, review record or commit count once)",
      ]),
    ],
  ];
}

/** Cases the history, the working tree and the schema decide. */
function repoCases({ base, side, head }) {
  const at = (name) => `.trellis/proposals/${name}`;
  const commitCase = (name, commit, problem) => [
    name,
    proposal(commit),
    1,
    refusal(at(name), "missing-evidence", [`failsAt.commit: ${commit} ${problem}`]),
  ];
  return [
    commitCase("commit-unknown.json", "f".repeat(40), "is not a commit of this repository"),
    commitCase("commit-not-an-ancestor.json", side, "is not a strict ancestor of HEAD"),
    commitCase("commit-is-head.json", head, "is HEAD itself, not a strict ancestor of HEAD"),
    [
      "check-file-outside.json",
      proposal(base, {
        check: { command: "node ../evidence.mjs", files: ["../evidence.mjs"], setup: null },
      }),
      1,
      refusal(at("check-file-outside.json"), "missing-evidence", [
        "check.files.0: ../evidence.mjs leaves the repository",
      ]),
    ],
    [
      "reserved-class.json",
      proposal(base, { class: "unclassified" }),
      1,
      [
        `correct propose: ${at("reserved-class.json")} is invalid; check not run`,
        "  class: is a queue state (unclassified, dismissed), not the class of a mistake",
        'fix: correct each named key; the format is in docs/architecture.md, "Correction loop"',
        "",
      ].join("\n"),
    ],
  ];
}

/** Commits the fixture as `base`, a `side` branch commit and `head` on `main`; fixed SHAs. */
function buildHistory(dir) {
  initRepo(dir, [OWNER_MARKER]);
  const base = commitAt(dir, "base: the failing commit", "2026-11-01T10:00:00Z", {});
  gitAt(["switch", "-q", "-c", "side"], dir, "2026-11-02T10:00:00Z");
  const side = commitAt(dir, "side: not on main", "2026-11-02T10:00:00Z", { "side.txt": "x\n" });
  gitAt(["switch", "-q", "main"], dir, "2026-11-02T10:00:00Z");
  const head = commitAt(dir, "head", "2026-11-03T10:00:00Z", { "app.js": "export {};\n" });
  return { base, side, head };
}

export default function drive() {
  withFixtures(["corrections/proposals/repo"], (dir) => {
    const shas = buildHistory(dir);
    const cases = [...queueCases(shas), ...repoCases(shas)];
    // All proposal files exist before the snapshot, untracked, where the convention puts them.
    mkdirSync(join(dir, ".trellis/proposals"));
    for (const [name, content] of cases) {
      writeFileSync(join(dir, ".trellis/proposals", name), `${JSON.stringify(content, null, 2)}\n`);
    }
    const before = snapshot(dir);
    for (const [name, , exit, out] of cases) propose(dir, name, exit, out);
    expectExact({
      label:
        "report lists what propose accepts: missing-evidence, not the one-PR or enforced class",
      args: ["correct", "report"],
      cwd: dir,
      exit: 0,
      out: "missing-evidence 2\ntriage: 2 entries are unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)\n",
    });
    if (snapshot(dir) !== before) {
      throw new DriveFailure("the repository changed: propose must write nothing");
    }
    console.log("## the repository is unchanged: status, refs, HEAD and queue as before\nok\n");
  });
}
