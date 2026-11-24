import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ROOT,
  SIGNAL_PREFIXES,
  WORKAROUND_TAGS,
  addedWorkaroundComments,
  collectCorrections,
  githubRepo,
  isRevertCommit,
  parseCommitLog,
  parseReviewAdditions,
  serializeCorrection,
  unquoteGitPath,
} from "./index.ts";
import type { AddedReview, CommitHistory } from "./index.ts";

const [HACK, WORKAROUND, XXX, FIXME] = WORKAROUND_TAGS;
const SHA = "0123456789abcdef0123456789abcdef01234567";

/** A history whose commits have the diff `diff(sha)` and added the review records `reviews(sha)`. */
function history(
  diff: (sha: string) => string,
  reviews: (sha: string) => AddedReview[] = () => [],
): CommitHistory {
  return { diff, addedReviews: reviews };
}

describe("parseCommitLog", () => {
  it("splits NUL-separated records into the four fields; the body keeps its newlines", () => {
    const log = `${SHA}\x1f2026-11-02\x1fRevert "x"\x1fThis reverts commit ${SHA}.\n\0${SHA}\x1f2026-11-03\x1fdocs\x1f\0`;
    expect(parseCommitLog(log)).toEqual([
      {
        sha: SHA,
        date: "2026-11-02",
        subject: 'Revert "x"',
        body: `This reverts commit ${SHA}.\n`,
      },
      { sha: SHA, date: "2026-11-03", subject: "docs", body: "" },
    ]);
    expect(parseCommitLog("")).toEqual([]);
  });
});

describe("isRevertCommit", () => {
  const commit = (subject: string, body = "") => ({ sha: SHA, date: "2026-11-01", subject, body });

  it("recognises git's and GitHub's subject and git's body line", () => {
    expect(isRevertCommit(commit('Revert "feat: x (#1)" (#2)'))).toBe(true);
    expect(
      isRevertCommit(commit("undo", `Because.\nThis reverts commit ${SHA.slice(0, 7)}.`)),
    ).toBe(true);
  });

  it("ignores a mention elsewhere", () => {
    expect(isRevertCommit(commit('docs: Revert "x" explained'))).toBe(false);
    expect(isRevertCommit(commit("fix", `See: This reverts commit ${SHA}`))).toBe(false);
    expect(isRevertCommit(commit("Reverting the cache"))).toBe(false);
  });
});

describe("unquoteGitPath", () => {
  it("decodes C escapes and octal UTF-8 bytes; leaves plain paths alone", () => {
    expect(unquoteGitPath('"b/a\\tb\\"c\\\\d"')).toBe('b/a\tb"c\\d');
    expect(unquoteGitPath('"b/caf\\303\\251.md"')).toBe("b/café.md");
    expect(unquoteGitPath("b/plain name")).toBe("b/plain name");
    expect(unquoteGitPath('"b/100%"')).toBe("b/100%");
  });
});

describe("addedWorkaroundComments", () => {
  it("reads added tagged comment lines with their new line numbers, by hunk counts", () => {
    const diff = [
      "diff --git a/src/a.js b/src/a.js",
      "index 1..2 100644",
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "@@ -2 +2,2 @@",
      `-// ${FIXME}: removed`,
      `+  run(); // ${HACK}: added`,
      `+const s = "${XXX} in a string";`,
      "@@ -9,0 +11 @@",
      // An added line that looks like a file header stays content.
      `+++ b/fake // ${WORKAROUND}`,
      "\\ No newline at end of file",
      "diff --git a/b c.sh b/b c.sh",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/b c.sh\t",
      "@@ -0,0 +1,2 @@",
      "+#!/bin/sh",
      `+# ${FIXME} quote`,
      'diff --git "a/t\\tx.py" "b/t\\tx.py"',
      "--- /dev/null",
      '+++ "b/t\\tx.py"',
      "@@ -0,0 +1 @@",
      `+x = 1  # ${XXX}`,
      "diff --git a/gone.js b/gone.js",
      "deleted file mode 100644",
      "--- a/gone.js",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      `-// ${HACK}`,
      // A pure rename (`--find-renames`) has no hunks: its lines are not added.
      "diff --git a/old.js b/new.js",
      "similarity index 100%",
      "rename from old.js",
      "rename to new.js",
      "",
    ].join("\n");
    expect(addedWorkaroundComments(diff)).toEqual([
      { path: "src/a.js", line: 2, tag: HACK, remark: "added" },
      { path: "src/a.js", line: 11, tag: WORKAROUND, remark: "" },
      { path: "b c.sh", line: 2, tag: FIXME, remark: "quote" },
      { path: "t\tx.py", line: 1, tag: XXX, remark: "" },
    ]);
  });

  it("takes the tag only right after a comment marker that starts the line or follows whitespace", () => {
    const hunk = (lines: string[]) =>
      [
        "--- a/f",
        "+++ b/f",
        `@@ -0,0 +1,${String(lines.length)} @@`,
        ...lines.map((l) => `+${l}`),
      ].join("\n");
    const tagged = [
      `/** ${XXX} */`,
      ` * ${FIXME}: later`,
      `-- ${HACK} sql`,
      `; ${WORKAROUND}`,
      `<!--${FIXME}-->`,
      `x(); //${HACK}`,
      `x(); // ${HACK}: drop once # ${FIXME} below is fixed`,
    ];
    const untagged = [
      `${HACK}: no marker`,
      `x();//${HACK}`,
      `// see ${FIXME} below`,
      `// ${HACK}S`,
      `# ${XXX}L size`,
      `"// ${HACK}"`,
      `Search for **${FIXME}** markers`,
      `- **${XXX}** placeholder`,
      `**${FIXME}** at the start`,
      `*${HACK}* in italics`,
      `total = a * ${XXX}`,
    ];
    expect(
      addedWorkaroundComments(hunk([...tagged, ...untagged])).map((c) => [c.line, c.remark]),
    ).toEqual([
      [1, ""],
      [2, "later"],
      [3, "sql"],
      [4, ""],
      [5, ""],
      [6, ""],
      [7, `drop once # ${FIXME} below is fixed`],
    ]);
  });
});

describe("githubRepo", () => {
  it("reads https, ssh and scp forms of github.com", () => {
    const repo = { owner: "acme", repo: "widgets" };
    for (const url of [
      "https://github.com/acme/widgets.git",
      "https://github.com/acme/widgets",
      "https://token@github.com/acme/widgets/",
      "ssh://git@github.com/acme/widgets.git",
      "ssh://git@github.com:22/acme/widgets",
      "git@github.com:acme/widgets.git",
      "git://github.com/acme/widgets.git\n",
    ]) {
      expect(githubRepo(url), url).toEqual(repo);
    }
    expect(githubRepo("https://github.com/acme/my.repo.git")).toEqual({
      owner: "acme",
      repo: "my.repo",
    });
  });

  it("returns null for another host or path shape", () => {
    for (const url of [
      "https://gitlab.com/acme/widgets.git",
      "https://github.com.evil.example/acme/widgets",
      "https://github.com/acme",
      "https://github.com/acme/widgets/tree/main",
      "/srv/git/widgets.git",
    ]) {
      expect(githubRepo(url), url).toBeNull();
    }
  });
});

describe("collectCorrections", () => {
  it("queues every signal as unclassified with its kind as note prefix, since the date only", () => {
    expect(SIGNAL_PREFIXES).toEqual({
      revert: "revert: ",
      "workaround comment": "workaround comment: ",
      "review finding": "review finding: ",
    });
    const commits = [
      { sha: "a".repeat(40), date: "2025-12-31", subject: 'Revert "old"', body: "" },
      { sha: "b".repeat(40), date: "2026-01-01", subject: 'Revert "new"', body: "" },
    ];
    const asked: string[] = [];
    const diffOf = (sha: string) => {
      asked.push(sha);
      return ["+++ b/x/a b.js", "@@ -0,0 +1 @@", `+// ${HACK}: y`].join("\n");
    };
    const github = { owner: "o", repo: "r" };
    const { entries, skipped } = collectCorrections(commits, "2026-01-01", history(diffOf), {
      github,
      skipPaths: new Set(),
    });
    expect(skipped).toEqual([]);
    expect(entries).toEqual([
      {
        date: "2026-01-01",
        class: "unclassified",
        source: `https://github.com/o/r/commit/${"b".repeat(40)}`,
        note: 'revert: Revert "new"',
        rule: null,
      },
      {
        date: "2026-01-01",
        class: "unclassified",
        source: `https://github.com/o/r/blob/${"b".repeat(40)}/x/a%20b.js#L1`,
        note: `workaround comment: ${HACK} comment added in x/a b.js:1: y`,
        rule: null,
      },
    ]);
    expect(asked).toEqual(["b".repeat(40)]);
  });

  it("uses the SHA without GitHub, clips long notes after the prefix and skips the given paths", () => {
    const sha = "c".repeat(40);
    const long = `// ${FIXME} ${"x".repeat(300)}`;
    const diff = [
      "+++ b/f",
      "@@ -0,0 +7 @@",
      `+${long}`,
      "+++ b/.trellis/q.jsonl",
      "@@ -0,0 +1 @@",
      `+{"note":"x(); // ${HACK}: y"}`,
    ].join("\n");
    const commit = { sha, date: "2026-01-02", subject: "feat", body: "" };
    const { entries } = collectCorrections(
      [commit],
      "2026-01-01",
      history(() => diff),
      { github: null, skipPaths: new Set() },
    );
    expect(entries.map((e) => e.source)).toEqual([`${sha}:f:7`, `${sha}:.trellis/q.jsonl:1`]);
    expect(entries[0]?.note).toHaveLength("workaround comment: ".length + 200);
    expect(entries[0]?.note).toMatch(/^workaround comment: FIXME comment added in f:7: x+…$/);
    const skipping = collectCorrections(
      [commit],
      "2026-01-01",
      history(() => diff),
      { github: null, skipPaths: new Set([".trellis/q.jsonl"]) },
    );
    expect(skipping.entries.map((e) => e.source)).toEqual([`${sha}:f:7`]);
  });

  it("writes notes that hold no tagged marker, so a committed queue line yields no entry", () => {
    const prefix = `${HACK} comment added in f:1: `;
    // Clipping at 200 characters would turn a trailing `// FIXMEs` into a tagged `// FIXME…`.
    const clippedIntoTag = `: ${"a".repeat(199 - prefix.length - ` // ${FIXME}`.length)} // ${FIXME}s tail`;
    const remarks = [`:// ${FIXME} x`, `-# ${XXX}`, `: drop once # ${FIXME} below`, clippedIntoTag];
    const commits = [
      ...remarks.map((_, i) => ({
        sha: String(i).repeat(40),
        date: "2026-01-02",
        subject: "feat",
        body: "",
      })),
      {
        sha: "r".repeat(40),
        date: "2026-01-02",
        subject: `Revert "docs: explain // ${HACK} tags"`,
        body: "",
      },
      { sha: "s".repeat(40), date: "2026-01-02", subject: `Revert "x" // ${FIXME}`, body: "" },
      {
        sha: "t".repeat(40),
        date: "2026-01-02",
        subject: `// ${FIXME} first`,
        body: `This reverts commit ${SHA}.`,
      },
    ];
    const diffOf = (sha: string) => {
      const remark = remarks[Number(sha[0])];
      return remark === undefined
        ? ""
        : ["+++ b/f", "@@ -0,0 +1 @@", `+x(); // ${HACK}${remark}`].join("\n");
    };
    const { entries } = collectCorrections(commits, "2026-01-01", history(diffOf), {
      github: null,
      skipPaths: new Set(),
    });
    expect(entries.map((e) => e.note)).toEqual([
      `workaround comment: ${HACK} comment added in f:1`,
      `workaround comment: ${HACK} comment added in f:1`,
      `workaround comment: ${HACK} comment added in f:1: drop once`,
      expect.stringMatching(/^workaround comment: HACK comment added in f:1: a+$/),
      'revert: Revert "docs: explain',
      'revert: Revert "x"',
      `revert: revert commit ${"t".repeat(40)}`,
    ]);
    for (const entry of entries) {
      const queueLine = [
        "+++ b/q.jsonl",
        "@@ -0,0 +1 @@",
        `+${serializeCorrection(entry).trimEnd()}`,
      ].join("\n");
      expect(addedWorkaroundComments(queueLine), entry.note).toEqual([]);
    }
  });
});

describe("collectCorrections: review record", () => {
  const PATH = ".trellis/evidence/7/review.json";
  const commit = { sha: "d".repeat(40), date: "2026-11-22", subject: "feat: x (#9)", body: "" };
  const finding = (severity: string, resolution: string | undefined, line: number | null = 3) => ({
    severity,
    file: "src/a.ts",
    line,
    summary: `${severity} summary`,
    ...(resolution === undefined ? {} : { resolution }),
  });
  const record = (findings: unknown[], issue = 7) =>
    JSON.stringify({
      schema: 1,
      issue,
      reviewer: "omp task/reviewer",
      changedHash: "a".repeat(64),
      verdict: "approve",
      findings,
    });
  const collect = (reviews: AddedReview[], github: { owner: string; repo: string } | null = null) =>
    collectCorrections(
      [commit],
      "2026-01-01",
      history(
        () => "",
        (sha) => (sha === commit.sha ? reviews : []),
      ),
      { github, skipPaths: new Set() },
    );

  it("review record: blocker and major findings become entries whatever their resolution; minor and nit do not", () => {
    const text = record([
      finding("minor", undefined),
      finding("blocker", "fixed"),
      finding("nit", "fixed"),
      finding("major", "ticket:#12", null),
      finding("major", "wontfix: covered by #9"),
    ]);
    const { entries, skipped } = collect([{ path: PATH, text }]);
    expect(skipped).toEqual([]);
    expect(entries).toEqual([
      {
        date: "2026-11-22",
        class: "unclassified",
        source: `${commit.sha}:${PATH}#finding-2`,
        note: "review finding: blocker, fixed on #7 at src/a.ts:3: blocker summary",
        rule: null,
      },
      {
        date: "2026-11-22",
        class: "unclassified",
        source: `${commit.sha}:${PATH}#finding-4`,
        note: "review finding: major, ticket on #7 at src/a.ts: major summary",
        rule: null,
      },
      {
        date: "2026-11-22",
        class: "unclassified",
        source: `${commit.sha}:${PATH}#finding-5`,
        note: "review finding: major, wontfix on #7 at src/a.ts:3: major summary",
        rule: null,
      },
    ]);
    const github = collect([{ path: PATH, text }], { owner: "o", repo: "r" });
    expect(github.entries.map((e) => e.source)).toEqual(
      [2, 4, 5].map(
        (i) => `https://github.com/o/r/blob/${commit.sha}/${PATH}#finding-${String(i)}`,
      ),
    );
  });

  it("review record: a record that does not parse is skipped with its first problem", () => {
    const unresolved = record([finding("major", undefined)], 8);
    const { entries, skipped } = collect([
      { path: PATH, text: "{" },
      { path: ".trellis/evidence/8/review.json", text: unresolved },
      { path: ".trellis/evidence/9/review.json", text: record([], 7) },
      { path: ".trellis/evidence/10/review.json", text: record([finding("major", "fixed")], 10) },
    ]);
    expect(skipped).toEqual([
      expect.stringMatching(/^\.trellis\/evidence\/7\/review\.json at ddddddd: invalid JSON \(/),
      '.trellis/evidence/8/review.json at ddddddd: findings.0.resolution: major finding has no resolution; it needs "fixed", "ticket:#<n>", or "wontfix: <reason>"',
      ".trellis/evidence/9/review.json at ddddddd: issue: must be 9, the issue of its folder",
    ]);
    expect(entries.map((e) => e.source)).toEqual([
      `${commit.sha}:.trellis/evidence/10/review.json#finding-1`,
    ]);
  });

  it("review record: the note is one line, clipped to 200 characters, without a tagged marker", () => {
    const summary = `First line.\n  Second\tline: x(); // ${FIXME} later ${"y".repeat(300)}`;
    const long = `Long ${"z".repeat(300)}`;
    const text = record([
      { ...finding("major", "fixed"), summary },
      { ...finding("blocker", "fixed"), summary: long },
      { ...finding("major", "fixed"), summary: `// ${HACK}` },
    ]);
    const notes = collect([{ path: PATH, text }]).entries.map((e) => e.note);
    expect(notes).toEqual([
      "review finding: major, fixed on #7 at src/a.ts:3: First line. Second line: x();",
      expect.stringMatching(/^review finding: blocker, fixed on #7 at src\/a\.ts:3: Long z+…$/),
      "review finding: major, fixed on #7 at src/a.ts:3",
    ]);
    expect(notes[1]).toHaveLength("review finding: ".length + 200);
    for (const note of notes) {
      expect(addedWorkaroundComments(`+++ b/q\n@@ -0,0 +1 @@\n+${note}`)).toEqual([]);
    }
  });

  it("review record: the comment scan leaves out every path under .trellis/evidence/", () => {
    const tagged = `+  "summary": "x(); // ${HACK}: y",`;
    const diff = [
      "+++ b/.trellis/evidence/10/review.json",
      "@@ -0,0 +1 @@",
      tagged,
      "+++ b/.trellis/evidence/10/P1.txt",
      "@@ -0,0 +1 @@",
      tagged,
      "+++ b/docs/.trellis/evidence/a.txt",
      "@@ -0,0 +1 @@",
      tagged,
    ].join("\n");
    const { entries } = collectCorrections(
      [commit],
      "2026-01-01",
      history(() => diff),
      { github: null, skipPaths: new Set() },
    );
    expect(entries.map((e) => e.source)).toEqual([`${commit.sha}:docs/.trellis/evidence/a.txt:1`]);
  });

  it("review record: parseReviewAdditions keeps each commit's review record paths", () => {
    const output = [
      "",
      `${"a".repeat(40)}\n\n.trellis/evidence/7/review.json\n.trellis/evidence/12/review.json\n`,
      `${"b".repeat(40)}\n\n.trellis/evidence/0/review.json\n.trellis/evidence/x/review.json\n`,
      `${"c".repeat(40)}\n\nfixtures/.trellis/evidence/7/review.json\n.trellis/evidence/7/P1.txt\n`,
    ].join("\0");
    expect(parseReviewAdditions(output)).toEqual(
      new Map([
        ["a".repeat(40), [".trellis/evidence/7/review.json", ".trellis/evidence/12/review.json"]],
      ]),
    );
  });

  describe("former evidence root", () => {
    // A stand-in for a root the evidence lived under before it moved (`.trellis/evidence/` after #449).
    const FORMER = ".former/evidence/";
    const BOTH = [EVIDENCE_ROOT, FORMER];

    it("former evidence root: comments under every root are skipped, records under every root count", () => {
      const diff = [`+++ b/${FORMER}10/P1.txt`, "@@ -0,0 +1 @@", `+x(); // ${HACK}: quoted`].join(
        "\n",
      );
      const reviews = [
        { path: `${FORMER}7/review.json`, text: record([finding("major", "fixed")]) },
      ];
      const run = (roots: readonly string[]) =>
        collectCorrections(
          [commit],
          "2026-01-01",
          history(
            () => diff,
            () => reviews,
          ),
          {
            github: null,
            skipPaths: new Set(),
            roots,
          },
        ).entries.map((e) => e.source);
      expect(run(BOTH)).toEqual([`${commit.sha}:${FORMER}7/review.json#finding-1`]);
      // Only the current root: the quoted tag is queued, the record is no review record.
      expect(run([EVIDENCE_ROOT])).toEqual([`${commit.sha}:${FORMER}10/P1.txt:1`]);
      const output = `${"a".repeat(40)}\n\n${FORMER}7/review.json\n${PATH}\n`;
      expect(parseReviewAdditions(output, BOTH).get("a".repeat(40))).toEqual([
        `${FORMER}7/review.json`,
        PATH,
      ]);
      expect(parseReviewAdditions(output, [EVIDENCE_ROOT]).get("a".repeat(40))).toEqual([PATH]);
    });
  });
});
