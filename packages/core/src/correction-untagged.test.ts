import { describe, expect, it } from "vitest";
import {
  CORRECTIONS_PATH,
  EVIDENCE_ROOT,
  EVIDENCE_ROOTS,
  WORKAROUND_TAGS,
  collectCorrections,
  collectCorrectionsWithUntagged,
  parseCorrectionQueue,
  serializeCorrection,
} from "./index.ts";
import type { AddedReview, CollectScope, CommitHistory } from "./index.ts";

const [HACK, WORKAROUND, XXX, FIXME] = WORKAROUND_TAGS;
const A = { sha: "a".repeat(40), date: "2026-11-02", subject: "feat: a", body: "" };
const B = { sha: "b".repeat(40), date: "2026-11-03", subject: "feat: b", body: "" };
const EARLY = { sha: "e".repeat(40), date: "2026-10-31", subject: "feat: early", body: "" };
const SINCE = "2026-11-01";
const LOCAL: CollectScope = { github: null, skipPaths: new Set() };

/** A history whose commits have the diffs and added review records given by SHA. */
function history(
  diffs: Record<string, string>,
  reviews: Record<string, AddedReview[]> = {},
): CommitHistory {
  return { diff: (sha) => diffs[sha] ?? "", addedReviews: (sha) => reviews[sha] ?? [] };
}

/** A new file at `path` whose lines are `lines`, as `git diff-tree -p -U0` prints it. */
function added(path: string, lines: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${String(lines.length)} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

/** The comment texts of `lines` added as a new file at `path`. */
function texts(path: string, lines: readonly string[], scope: CollectScope = LOCAL): string[] {
  const { untagged } = collectCorrectionsWithUntagged(
    [A],
    SINCE,
    history({ [A.sha]: added(path, lines) }),
    scope,
  );
  return untagged.flatMap((commit) => commit.candidates.map((candidate) => candidate.text));
}

describe("untagged text and identity", () => {
  const appDiff = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1111111..2222222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -3,0 +4,3 @@",
    "+// keep the cache warm between runs",
    '+const url = "https://example.com/a // b"; // trailing remark',
    "+run(); /* inline block */ after(); // dropped after a block",
    "@@ -20 +23,4 @@",
    "-old();",
    "+/**",
    "+ * Explains the retry budget.",
    "+ * Second line **/ code();",
    // An added line that looks like a file header stays content of src/app.ts.
    "+++ b/fake.ts // header-like addition",
    'diff --git "a/docs/caf\\303\\251 notes.md" "b/docs/caf\\303\\251 notes.md"',
    "--- /dev/null",
    '+++ "b/docs/caf\\303\\251 notes.md"',
    "@@ -0,0 +1,4 @@",
    "+Text <!-- html remark --> more",
    "+<!-- opens",
    "+closes here ---> tail",
    "+plain prose after the block",
  ].join("\n");
  const scriptDiff = [
    added("tools/run.py", ["x = a // b  # python remark", "#!/usr/bin/env python"]),
    added("db/q.sql", ["SELECT 1; -- sql remark"]),
  ].join("\n");
  const diffs = { [A.sha]: appDiff, [B.sha]: scriptDiff, [EARLY.sha]: added("e.ts", ["// early"]) };
  const run = (github: CollectScope["github"]) =>
    collectCorrectionsWithUntagged([EARLY, A, B], SINCE, history(diffs), {
      github,
      skipPaths: new Set(),
    });
  const expected: [typeof A, string, number, string][] = [
    [A, "src/app.ts", 4, "keep the cache warm between runs"],
    [A, "src/app.ts", 5, "trailing remark"],
    [A, "src/app.ts", 6, "inline block"],
    [A, "src/app.ts", 24, "Explains the retry budget."],
    [A, "src/app.ts", 25, "Second line"],
    [A, "src/app.ts", 26, "header-like addition"],
    [A, "docs/café notes.md", 1, "html remark"],
    [A, "docs/café notes.md", 2, "opens"],
    [A, "docs/café notes.md", 3, "closes here"],
    [B, "tools/run.py", 1, "python remark"],
    [B, "db/q.sql", 1, "sql remark"],
  ];

  it("untagged text and identity: text only, in commit and line order, without a source of its own", () => {
    const { entries, skipped, untagged } = run(null);
    expect(untagged.map(({ sha, date }) => [sha, date])).toEqual([
      [A.sha, A.date],
      [B.sha, B.date],
    ]);
    const flat = untagged.flatMap((commit) => commit.candidates);
    expect(flat.map((c) => [c.identity.sha, c.identity.path, c.identity.line, c.text])).toEqual(
      expected.map(([commit, path, line, text]) => [commit.sha, path, line, text]),
    );
    expect(flat.map((c) => c.identity.source)).toEqual(
      expected.map(([commit, path, line]) => `${commit.sha}:${path}:${String(line)}`),
    );
    expect(flat.map((c) => c.identity.date)).toEqual(expected.map(([commit]) => commit.date));
    // Nothing is queued: the walk's entries are those of ordinary collection.
    expect(entries).toEqual([]);
    expect(skipped).toEqual([]);
    expect(collectCorrections([EARLY, A, B], SINCE, history(diffs), LOCAL)).toEqual({
      entries,
      skipped,
    });
  });

  it("untagged text and identity: rows are queue-valid, unclassified, with the blob URL of each line", () => {
    const flat = run({ owner: "acme", repo: "widgets" }).untagged.flatMap((c) => c.candidates);
    expect(flat.map((c) => c.identity.source)).toEqual(
      expected.map(
        ([commit, path, line]) =>
          `https://github.com/acme/widgets/blob/${commit.sha}/${path.replace("café notes", "caf%C3%A9%20notes")}#L${String(line)}`,
      ),
    );
    expect(flat.map((c) => c.row)).toEqual(
      flat.map(({ identity, text }) => ({
        date: identity.date,
        class: "unclassified",
        source: identity.source,
        note: `workaround comment: comment added in ${identity.path}:${String(identity.line)}: ${text}`,
        rule: null,
      })),
    );
    const queue = flat.map((c) => serializeCorrection(c.row)).join("");
    expect(parseCorrectionQueue(queue)).toEqual(flat.map((c) => c.row));
  });

  it("untagged text and identity: a long comment's note is clipped, its text is not", () => {
    const long = `why ${"w".repeat(300)}`;
    const [candidate] = collectCorrectionsWithUntagged(
      [A],
      SINCE,
      history({ [A.sha]: added("a.ts", [`// ${long}`]) }),
      LOCAL,
    ).untagged.flatMap((c) => c.candidates);
    expect(candidate?.text).toBe(long);
    expect(candidate?.row.note).toHaveLength("workaround comment: ".length + 200);
    expect(candidate?.row.note.endsWith("…")).toBe(true);
  });
});

describe("deterministic signals stay out", () => {
  const PATH = ".aletha/evidence/7/review.json";
  const record = (findings: unknown[]) =>
    JSON.stringify({
      schema: 1,
      issue: 7,
      reviewer: "omp task/reviewer",
      changedHash: "a".repeat(64),
      verdict: "approve",
      findings,
    });
  const major = { severity: "major", file: "src/a.ts", line: 3, summary: "s", resolution: "fixed" };

  it("deterministic signals stay out: each tag and a mixed-marker line keep their one entry and give no candidate", () => {
    const lines = [
      `// ${HACK}: one`,
      `x(); # ${WORKAROUND} two`,
      `/* ${XXX} three */`,
      `<!-- ${FIXME} four -->`,
      `run(); // keep this # ${FIXME} soon`,
    ];
    for (const line of lines) {
      const histories = history({ [A.sha]: added("src/m.ts", [line]) });
      const on = collectCorrectionsWithUntagged([A], SINCE, histories, LOCAL);
      expect(on.untagged).toEqual([]);
      expect(on.entries).toHaveLength(1);
      expect(on.entries[0]?.source).toBe(`${A.sha}:src/m.ts:1`);
      expect({ entries: on.entries, skipped: on.skipped }).toEqual(
        collectCorrections([A], SINCE, histories, LOCAL),
      );
    }
  });

  it("deterministic signals stay out: reverts, tagged lines and review records are equal with projection off and on", () => {
    const revert = { ...B, subject: 'Revert "feat: a"', body: `This reverts commit ${A.sha}.` };
    const diffs = {
      [A.sha]: added("src/a.ts", [`/* ${HACK}: start`, " * continued text", " */", "// plain"]),
      [revert.sha]: added("src/b.ts", [`x(); // ${XXX}`]),
    };
    const reviews = {
      [A.sha]: [
        { path: PATH, text: record([major]) },
        { path: ".aletha/evidence/8/review.json", text: "{" },
      ],
    };
    const off = collectCorrections([A, revert], SINCE, history(diffs, reviews), LOCAL);
    const on = collectCorrectionsWithUntagged([A, revert], SINCE, history(diffs, reviews), LOCAL);
    expect({ entries: on.entries, skipped: on.skipped }).toEqual(off);
    expect(off.entries.map((e) => e.source)).toEqual([
      `${A.sha}:src/a.ts:1`,
      `${A.sha}:${PATH}#finding-1`,
      revert.sha,
      `${revert.sha}:src/b.ts:1`,
    ]);
    expect(off.skipped).toEqual([
      expect.stringMatching(/^\.aletha\/evidence\/8\/review\.json at aaaaaaa: invalid JSON \(/),
    ]);
    // The tagged opener's line is its entry only; the lines below it are other comment lines.
    expect(on.untagged.flatMap((c) => c.candidates.map((x) => [x.identity.line, x.text]))).toEqual([
      [2, "continued text"],
      [4, "plain"],
    ]);
  });
});

describe("exclude non comment data", () => {
  it("exclude non comment data: unchanged, removed, renamed, empty and earlier lines give nothing", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-// removed remark",
      "+//",
      "@@ -4,0 +5,2 @@",
      "+/* */",
      "+// ----",
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-// gone remark",
    ].join("\n");
    const diffs = { [A.sha]: diff, [EARLY.sha]: added("e.ts", ["// earlier remark"]) };
    const result = collectCorrectionsWithUntagged([EARLY, A], SINCE, history(diffs), LOCAL);
    expect(result.untagged).toEqual([]);
  });

  it("exclude non comment data: both queues and every evidence root, current and former", () => {
    const remark = ["# queued remark", "// queued remark", "<!-- queued remark -->"];
    const scope = { github: null, skipPaths: new Set(["notes/queue.yml"]) };
    for (const path of [
      CORRECTIONS_PATH,
      "notes/queue.yml",
      ...EVIDENCE_ROOTS.flatMap((root) => [`${root}9/P1.ts`, `${root}9/summary.md`]),
    ]) {
      expect(texts(path, remark, scope)).toEqual([]);
    }
    // The default roots hold the current one and at least one former one.
    expect(EVIDENCE_ROOTS[0]).toBe(EVIDENCE_ROOT);
    expect(EVIDENCE_ROOTS.length).toBeGreaterThan(1);
    // The same lines elsewhere are comments, so only the path left them out.
    expect(texts("notes/other.yml", remark, scope)).toEqual(["queued remark"]);
    const former = { github: null, skipPaths: new Set<string>(), roots: [".former/evidence/"] };
    expect(texts(".former/evidence/3/a.ts", remark, former)).toEqual([]);
    expect(texts(".aletha/evidence/3/a.ts", remark, former)).toEqual(["queued remark"]);
  });

  it("exclude non comment data: quoted markers, URLs, operators and ambiguous code give nothing", () => {
    expect(
      texts("src/a.ts", [
        'const s = "// quoted remark";',
        "const t = `/* quoted */ and # hash`;",
        "fetch(https://example.com/x);",
        "i--; j -= 1;",
        "a; b; // ",
        "x = 'it''s'; y = re(/'/); // after an open quote",
        "//glued remark",
        "# not a ts comment",
        "-- not a ts comment",
        "; not a ts comment",
        " * continuation without a visible opener",
      ]),
    ).toEqual([]);
    expect(texts("a.py", ["q = a // b", "url = 'http://x#y'", "it's # after a quote"])).toEqual([]);
    expect(texts("a.yml", ["site: https://example.com/a#frag", "key: a#b"])).toEqual([]);
    expect(texts("q.sql", ["SELECT a--b", "SELECT '-- quoted'"])).toEqual([]);
    expect(texts("a.js", [";(function () {})()", "--i;"])).toEqual([]);
    expect(texts("notes.txt", ["// unknown kind of file"])).toEqual([]);
    expect(texts("Makefile", ["# no suffix"])).toEqual([]);
  });

  it("exclude non comment data: lines below an open string, heredoc, block scalar or fence give nothing", () => {
    const marker = "SYNTHETIC-MARKER";
    expect(
      texts("a.py", ["# before", 'HELP = """', `# ${marker} usage`, '"""', "# after"]),
    ).toEqual(["before"]);
    expect(
      texts("src/q.ts", [
        `const q = \`/* ${marker}`,
        "DELETE FROM users WHERE id = $1; // inside the template",
        "`; // after",
      ]),
    ).toEqual([]);
    // Code after a block comment's close on the same line can open a string too.
    const template = [`// ${marker} in template`, "DELETE FROM users; // raw code", "`;"];
    expect(texts("src/q.ts", ["const q = /* sql */ `", ...template])).toEqual(["sql"]);
    expect(texts("src/q.ts", ["/* doc */ const s = `", ...template])).toEqual(["doc"]);
    expect(texts("src/q.ts", ["/*", " * a", " * b */ const s = `", ...template])).toEqual([
      "a",
      "b",
    ]);
    expect(texts("src/q.ts", ["/* a */ x(); /* b", "still b */ y();"])).toEqual(["a", "still b"]);
    expect(texts("run.sh", ["cat <<'EOF' # heredoc remark", `# ${marker}`, "EOF"])).toEqual([
      "heredoc remark",
    ]);
    expect(texts("ci.yml", ["run: | # scalar remark", `  echo x # ${marker}`])).toEqual([
      "scalar remark",
    ]);
    expect(texts("doc.md", ["```html", `<!-- ${marker} -->`, "```"])).toEqual([]);
    expect(texts("doc.md", ["~~~", `<!-- ${marker} -->`, "~~~"])).toEqual([]);
    // HTML closes `<!-->` and `<!--->` at once: the next line is markup, not comment text.
    expect(texts("a.html", ["<!--->", `<script>${marker}()</script>`])).toEqual([]);
    expect(texts("a.html", ["<!-->", `<p>${marker}</p>`])).toEqual([]);
    expect(texts("doc.md", ["It's a sentence <!-- md remark -->"])).toEqual(["md remark"]);
  });

  it("exclude non comment data: a marker in adjoining code stays out of the text, a neighbouring comment stays in", () => {
    const marker = "SYNTHETIC-MARKER";
    const lines = [
      `const s = "// ${marker}"; // genuine remark`,
      `/* first remark */ call("/* ${marker} */");`,
      `x("<!-- ${marker}"); y(); // last remark`,
    ];
    const got = texts("src/a.ts", lines);
    expect(got).toEqual(["genuine remark", "first remark", "last remark"]);
    expect(got.join("\n")).not.toContain(marker);
    // A line added inside an older block comment, or below a gap, has no visible opener.
    const gap = [
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1,0 +2 @@",
      "+/* opener remark",
      "@@ -2,0 +4 @@",
      "+ * after a context line",
    ].join("\n");
    const { untagged } = collectCorrectionsWithUntagged(
      [A],
      SINCE,
      history({ [A.sha]: gap }),
      LOCAL,
    );
    expect(untagged.flatMap((c) => c.candidates.map((x) => x.text))).toEqual(["opener remark"]);
  });
});
