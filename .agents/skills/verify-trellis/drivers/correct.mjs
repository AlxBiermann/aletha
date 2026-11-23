// Driver of features/correct.md: `trellis correct add|collect|report`. Contract: ../SKILL.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DriveFailure,
  OWNER_MARKER,
  ROOT,
  commitAt,
  expectExact,
  expectRun,
  gitAt,
  initRepo,
  node,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "corrections/queue/.trellis/corrections.jsonl",
  "corrections/invalid/.trellis/corrections.jsonl",
  "corrections/repo/src/app.js",
  "corrections/triage/corrections.jsonl",
];

/** Lints a queue file with Stage 0's `lintCorrections`; prints the errors as JSON. */
const STAGE0_LINT_QUEUE = `
const [module, file] = process.argv.slice(1);
const { lintCorrections } = await import(module);
const { readFileSync } = await import("node:fs");
process.stdout.write(JSON.stringify(lintCorrections(readFileSync(file, "utf8"))));
`;

/** Asserts that the Stage 0 check `tools/gate/checks/corrections.mjs` accepts the queue at `file`. */
function expectStage0AcceptsQueue(dir, file) {
  console.log(`## Stage 0 accepts the queue the CLI wrote`);
  const module = pathToFileURL(join(ROOT, "tools/gate/checks/corrections.mjs")).href;
  const result = node(["--input-type=module", "-e", STAGE0_LINT_QUEUE, module, file], dir);
  let errors;
  try {
    errors = JSON.parse(result.stdout);
  } catch {
    throw new DriveFailure(`Stage 0 lint failed (exit ${result.code}): ${result.stderr.trim()}`);
  }
  if (errors.length > 0) throw new DriveFailure(`Stage 0 rejects ${file}: ${errors.join("; ")}`);
  const lines = readFileSync(join(dir, file), "utf8").split("\n").length - 1;
  console.log(`tools/gate/checks/corrections.mjs: ${file} ok (${lines} lines)\nok\n`);
}

/** The line `report` ends with while `count` entries are unclassified. */
const TRIAGE_LINE = (count) =>
  `triage: ${count} ${count === 1 ? "entry is" : "entries are"} unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)\n`;

/** Asserts the class and note of every entry in the queue `file` of `dir`, as `<class> <note>`. */
function expectQueuedNotes(dir, file, expected) {
  console.log(`## ${file}: every collected entry is unclassified, its note starts with its kind`);
  const notes = readFileSync(join(dir, file), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((entry) => `${entry.class} ${entry.note}`);
  if (JSON.stringify(notes) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `${file} holds ${JSON.stringify(notes)}, expected ${JSON.stringify(expected)}`,
    );
  }
  console.log(`${notes.join("\n")}\nok\n`);
}

export default function drive() {
  withFixtures(
    ["corrections/queue", "corrections/invalid", "corrections/repo", "corrections/triage"],
    (queue, invalid, repo, triage) => {
      const tag = "HACK";
      const pad = (n) => String(n).padStart(2, "0");
      const localToday = (d = new Date()) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      // Sampled on both sides of the run, so a drive across local midnight passes too.
      const dateBefore = localToday();
      for (const dir of [queue, invalid, repo]) initRepo(dir, [OWNER_MARKER]);
      expectExact({
        label: "report lists the class with two unenforced entries, not the enforced or single one",
        args: ["correct", "report"],
        cwd: queue,
        exit: 0,
        out: "missing-evidence 2\n",
      });
      expectRun({
        label: "add appends a second flaky-test entry with today's date",
        args: [
          "correct",
          "add",
          "--class",
          "flaky-test",
          "--source",
          "https://github.com/acme/widgets/pull/8",
          "--note",
          "A test raced its own temp directory.",
        ],
        cwd: queue,
        exit: 0,
        includes: ["correct add: appended flaky-test (", ") to .trellis/corrections.jsonl\n"],
      });
      const dates = new Set([dateBefore, localToday()]);
      const last = readFileSync(join(queue, ".trellis/corrections.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .at(-1);
      const expected = [...dates].map((date) =>
        JSON.stringify({
          date,
          class: "flaky-test",
          source: "https://github.com/acme/widgets/pull/8",
          note: "A test raced its own temp directory.",
          rule: null,
        }),
      );
      if (!expected.includes(last)) {
        throw new DriveFailure(`add wrote ${last}, expected ${expected.join(" or ")}`);
      }
      expectStage0AcceptsQueue(queue, ".trellis/corrections.jsonl");
      expectExact({
        label: "report now lists both classes, by name at equal counts",
        args: ["correct", "report"],
        cwd: queue,
        exit: 0,
        out: "flaky-test 2\nmissing-evidence 2\n",
      });
      expectExact({
        label:
          "report lists the real class, never unclassified or dismissed, and counts the triage",
        args: ["correct", "report", "--file", "corrections.jsonl"],
        cwd: triage,
        exit: 0,
        out: `missing-evidence 2\n${TRIAGE_LINE(3)}`,
      });

      // Fixed identity and dates give the same SHAs on every drive.
      commitAt(repo, "base", "2020-01-01T10:00:00Z", {});
      const hack = commitAt(repo, "feat: retry", "2026-11-01T10:00:00Z", {
        "src/app.js": `const a = 1;\n  retry(); // ${tag}: the API drops the first call\nexport { a };\n`,
      });
      const cache = commitAt(repo, "feat: cache", "2026-11-02T10:00:00Z", { "cache.txt": "x\n" });
      gitAt(["revert", "--no-edit", cache], repo, "2026-11-03T10:00:00Z");
      const reverted = gitAt(["rev-parse", "HEAD"], repo, "2026-11-03T10:00:00Z");
      const shownSince = "main since 2026-01-01";
      expectExact({
        label: "collect adds the workaround comment and the revert since the date",
        args: ["correct", "collect", "--since", "2026-01-01"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified ${hack}:src/app.js:2`,
          `+ unclassified ${reverted}`,
          `correct collect: 2 entries added to .trellis/corrections.jsonl (1 revert, 1 workaround comment), 0 already queued; ${shownSince}`,
          "",
        ].join("\n"),
      });
      expectStage0AcceptsQueue(repo, ".trellis/corrections.jsonl");
      expectQueuedNotes(repo, ".trellis/corrections.jsonl", [
        `unclassified workaround comment: ${tag} comment added in src/app.js:2: the API drops the first call`,
        `unclassified revert: Revert "feat: cache"`,
      ]);
      expectExact({
        label: "report lists no class for collected signals, only the triage count",
        args: ["correct", "report"],
        cwd: repo,
        exit: 0,
        out: TRIAGE_LINE(2),
      });
      expectExact({
        label: "a second collect adds nothing: the sources are already queued",
        args: ["correct", "collect", "--since", "2026-01-01"],
        cwd: repo,
        exit: 0,
        out: `correct collect: 0 entries added to .trellis/corrections.jsonl (0 revert, 0 workaround comment), 2 already queued; ${shownSince}\n`,
      });
      expectExact({
        label: "a later --since leaves out the older comment commit",
        args: ["correct", "collect", "--since", "2026-11-02", "--file", "later.jsonl"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified ${reverted}`,
          "correct collect: 1 entry added to later.jsonl (1 revert, 0 workaround comment), 0 already queued; main since 2026-11-02",
          "",
        ].join("\n"),
      });
      gitAt(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo, "2026-11-04");
      expectExact({
        label: "with a GitHub origin the sources are blob and commit URLs",
        args: ["correct", "collect", "--since", "2026-01-01", "--file", "github.jsonl"],
        cwd: repo,
        exit: 0,
        out: [
          `+ unclassified https://github.com/acme/widgets/blob/${hack}/src/app.js#L2`,
          `+ unclassified https://github.com/acme/widgets/commit/${reverted}`,
          `correct collect: 2 entries added to github.jsonl (1 revert, 1 workaround comment), 0 already queued; ${shownSince}`,
          "",
        ].join("\n"),
      });
      expectExact({
        label: "an impossible --since date is rejected",
        args: ["correct", "collect", "--since", "2026-02-30"],
        cwd: repo,
        exit: 1,
        out: 'correct collect: --since must be a YYYY-MM-DD date, got "2026-02-30"\n',
      });

      const invalidQueue = readFileSync(join(invalid, ".trellis/corrections.jsonl"), "utf8");
      const named = [
        "correct: .trellis/corrections.jsonl is invalid; nothing written",
        "  .trellis/corrections.jsonl:2: class: must be kebab-case (a-z, 0-9, -)",
        "fix: correct each named line; the line format is in the `correct` skill",
        "",
      ].join("\n");
      expectExact({
        label: "report refuses an invalid queue, naming line and key",
        args: ["correct", "report"],
        cwd: invalid,
        exit: 1,
        out: named,
      });
      expectExact({
        label: "add refuses to append to an invalid queue",
        args: ["correct", "add", "--class", "flaky-test", "--source", "s", "--note", "n"],
        cwd: invalid,
        exit: 1,
        out: named,
      });
      if (readFileSync(join(invalid, ".trellis/corrections.jsonl"), "utf8") !== invalidQueue) {
        throw new DriveFailure("add changed the invalid queue");
      }
      console.log("## the invalid queue is unchanged\nok\n");
    },
  );
}
