import { describe, expect, it } from "vitest";
import { bundleDir } from "../lib/evidence-bundle.mjs";
import { firstMatch } from "../lib/glob.mjs";
import { lintTicketBody } from "./body.mjs";
import {
  globsOverlap,
  legacyScopeNotice,
  parseScope,
  predatesScopeGrammar,
  scopeOverlap,
  scopeReport,
} from "./scope.mjs";

const FORMAT = '"- `<glob>` [note]"';

/** A complete, valid ticket body with `scope` as its `## Scope` section. */
function ticket(scope) {
  return [
    "## Goal\n\nA goal.",
    "## Proof criteria\n\n- [ ] **P1** a behavior",
    `## Scope\n\n${scope}`,
    "## PRD\n\nprocess",
    "## Blocked by\n\nnone",
    "## Playbook\n\nchore",
  ].join("\n\n");
}

describe("parseScope", () => {
  it("reads a plain bullet", () => {
    expect(parseScope("- `tools/ticket/scope.mjs`")).toEqual({
      entries: [{ glob: "tools/ticket/scope.mjs", shared: false, note: "" }],
      errors: [],
    });
  });

  it("reads a noted bullet whose note holds code spans; only the first span is the glob", () => {
    const { entries, errors } = parseScope("- `tools/ticket.mjs` `cmdLint`, `startableIssue`");
    expect(errors).toEqual([]);
    expect(entries).toEqual([
      { glob: "tools/ticket.mjs", shared: false, note: "`cmdLint`, `startableIssue`" },
    ]);
  });

  it("reads a shared: bullet and strips the marker from the note", () => {
    const { entries, errors } = parseScope("- `.aletha/baseline.json` shared: only lowered");
    expect(errors).toEqual([]);
    expect(entries).toEqual([
      { glob: ".aletha/baseline.json", shared: true, note: "only lowered" },
    ]);
  });

  it("reads several bullets with the supported wildcards, skipping blank lines", () => {
    const text = [
      "- `packages/cli/src/map/**`",
      "",
      "- `**/scripts/**` protected",
      "- `packages/core/src/policy*`",
      "- `fixtures/?.json`",
      "- `**`",
    ].join("\n");
    const { entries, errors } = parseScope(text);
    expect(errors).toEqual([]);
    expect(entries.map((entry) => entry.glob)).toEqual([
      "packages/cli/src/map/**",
      "**/scripts/**",
      "packages/core/src/policy*",
      "fixtures/?.json",
      "**",
    ]);
    expect(entries[1]).toEqual({ glob: "**/scripts/**", shared: false, note: "protected" });
  });

  it("accepts protected paths and dot-directories without comment", () => {
    const text = "- `.github/workflows/gate.yml`\n- `.agents/skills/groom-ticket/SKILL.md`";
    expect(parseScope(text).errors).toEqual([]);
  });
});

describe("Scope lint", () => {
  const cases = [
    ["a prose line", "Whatever the change needs.", 'line "Whatever the change needs." is not'],
    [
      "a comma-separated line",
      "`tools/a.mjs`, `tools/b.mjs`",
      'line "`tools/a.mjs`, `tools/b.mjs`" is not',
    ],
    [
      "a bullet without a leading code span",
      "- the file `tools/a.mjs`",
      'line "- the file `tools/a.mjs`" is not',
    ],
    [
      "a bullet whose glob runs into a comma",
      "- `tools/a.mjs`, `tools/b.mjs`",
      'line "- `tools/a.mjs`, `tools/b.mjs`" is not',
    ],
    ["an indented line", "- `tools/a.mjs`\n  - `tools/b.mjs`", 'line "  - `tools/b.mjs`" is not'],
    ["a star bullet", "* `tools/a.mjs`", 'line "* `tools/a.mjs`" is not'],
    ["whitespace in the glob", "- `tools/a b.mjs`", 'glob "tools/a b.mjs" contains whitespace'],
    ["a brace", "- `tools/{a,b}.mjs`", 'glob "tools/{a,b}.mjs" uses unsupported "{"'],
    ["a bracket", "- `tools/[ab].mjs`", 'glob "tools/[ab].mjs" uses unsupported "["'],
    ["a negation", "- `!tools/a.mjs`", 'glob "!tools/a.mjs" uses unsupported "!"'],
    ["a leading slash", "- `/tools/a.mjs`", 'glob "/tools/a.mjs" starts with "/"'],
    ["a leading ./", "- `./tools/a.mjs`", 'glob "./tools/a.mjs" has a "." segment'],
    ["a .. segment", "- `tools/../a.mjs`", 'glob "tools/../a.mjs" has a ".." segment'],
    ["an empty segment", "- `tools//a.mjs`", 'glob "tools//a.mjs" has an empty segment'],
    ["a trailing slash", "- `tools/`", 'glob "tools/" has an empty segment'],
    ["a bare none", "none", '"## Scope" is "none"; list the paths the PR changes'],
  ];

  for (const [name, scope, message] of cases) {
    it(`reports ${name}`, () => {
      const errors = lintTicketBody(ticket(scope));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(message);
    });
  }

  it("reports a prose line with the format it should follow", () => {
    expect(lintTicketBody(ticket("Whatever the change needs."))).toEqual([
      `"## Scope" line "Whatever the change needs." is not ${FORMAT}`,
    ]);
  });

  it("reports a section without bullets", () => {
    // Through the lint, a blank Scope is the existing "is empty" error; parseScope has its own.
    expect(lintTicketBody(ticket("<!-- only a comment -->"))).toEqual([
      'section "## Scope" is empty',
    ]);
    expect(parseScope("\n\n").errors).toEqual([
      `"## Scope" needs at least one line like ${FORMAT}`,
    ]);
  });

  it("reports every bad line, not only the first", () => {
    const errors = lintTicketBody(ticket("- `tools/a.mjs`\nprose\n- `/abs`"));
    expect(errors).toEqual([
      `"## Scope" line "prose" is not ${FORMAT}`,
      '"## Scope" glob "/abs" starts with "/"; paths are relative to the repo root',
    ]);
  });

  it("accepts a valid Scope and ignores the template comment", () => {
    const scope = "<!-- Paths this ticket may change. -->\n- `README.md`";
    expect(lintTicketBody(ticket(scope))).toEqual([]);
  });
});

describe("a second path in a Scope note (#991)", () => {
  const topLevel = new Set(["packages", "tools", "fixtures", ".agents", "package.json"]);
  const lint = (scope) => lintTicketBody(ticket(scope), { topLevel });
  const second = (line, span) =>
    `"## Scope" line "${line}" names a second path "${span}" in its note. Fix: one path per bullet`;

  it("refuses a second path in a note that no bullet overlaps, a file or a glob, naming it", () => {
    const file = "- `packages/core/src/a.test.ts` shared: also `packages/core/src/b.test.ts`";
    const glob = "- `.agents/skills/x/features/m.md` covers `fixtures/metrics/rounds/**`";
    expect(lint(`${file}\n- \`tools/a.mjs\`\n${glob}`)).toEqual([
      second(file, "packages/core/src/b.test.ts"),
      second(glob, "fixtures/metrics/rounds/**"),
    ]);
  });

  it("passes other code spans and paths another bullet covers", () => {
    const scope = [
      "- `packages/core/src/gate-config.ts` shared: the `aletha/no-swallowed-catch` entry of `BUILTINS`",
      "- `packages/cli/src/x.ts` imports `@aletha/core`; `--schema 3` and `COPIED`",
      "- `.agents/skills/x/features/i.md` shared: names `references/solid.md` and `gate-config.ts`",
      "- `fixtures/reference/solid/**` new; its `package.json` is protected",
      "- `.agents/skills/x/features/level.md` covers `packages/core/src/gate-config*`",
    ].join("\n");
    expect(lint(scope)).toEqual([]);
  });

  it("is not a second path to ship and the overlap check, which read without the root names", () => {
    const line = "- `tools/a.mjs` and `tools/b.mjs`";
    expect(parseScope(line)).toEqual({
      entries: [{ glob: "tools/a.mjs", shared: false, note: "and `tools/b.mjs`" }],
      errors: [],
    });
    expect(parseScope(line, { topLevel }).errors).toEqual([second(line, "tools/b.mjs")]);
  });
});

describe("Scope transition", () => {
  const since = "2026-11-23T10:00:00Z";

  it("treats an issue created before the cut-off, or with no cut-off, as legacy", () => {
    expect(predatesScopeGrammar("2026-11-23T09:59:59Z", since)).toBe(true);
    expect(predatesScopeGrammar("2026-11-23T11:00:00+02:00", since)).toBe(true);
    expect(predatesScopeGrammar("2027-01-01T00:00:00Z", null)).toBe(true);
  });

  it("treats an unknown or unreadable creation time as legacy", () => {
    expect(predatesScopeGrammar(undefined, since)).toBe(true);
    expect(predatesScopeGrammar("yesterday", since)).toBe(true);
  });

  it("holds an issue created at or after the cut-off to the grammar", () => {
    expect(predatesScopeGrammar(since, since)).toBe(false);
    expect(predatesScopeGrammar("2026-11-23T10:00:01Z", since)).toBe(false);
  });

  it("accepts a legacy Scope only with legacyScope; other sections stay strict", () => {
    const body = ticket("`tools/a.mjs`, `tools/b.mjs`");
    expect(lintTicketBody(body)).toHaveLength(1);
    expect(lintTicketBody(body, { legacyScope: true })).toEqual([]);
    const broken = ticket("prose").replace("chore", "refactor");
    expect(lintTicketBody(broken, { legacyScope: true })).toEqual([
      '"## Playbook" must be one of feature, bugfix, chore; got "refactor"',
    ]);
    expect(lintTicketBody(ticket("<!-- only a comment -->"), { legacyScope: true })).toEqual([
      'section "## Scope" is empty',
    ]);
  });

  it("notices a legacy Scope with its first problem and the edit command", () => {
    expect(legacyScopeNotice(57, "`a`, `b`\nmore prose", "o/r")).toBe(
      `#57: notice: "## Scope" predates the Scope grammar ("## Scope" line "\`a\`, \`b\`" is not ${FORMAT}); accepted as written. Rewrite it as ${FORMAT} bullets: gh issue edit 57 -R o/r --body-file <file>`,
    );
  });

  it("gives no notice when the legacy Scope already parses or is empty", () => {
    expect(legacyScopeNotice(57, "- `tools/a.mjs`", "o/r")).toBeNull();
    expect(legacyScopeNotice(57, "", "o/r")).toBeNull();
  });
});

describe("scopeOverlap", () => {
  const entry = (text) => {
    const [glob, mark] = text.split(" ");
    return { glob, shared: mark === "shared", note: "" };
  };
  // The case table of #160: a, b, whether they overlap. A trailing " shared" marks a shared entry.
  const table = [
    ["tools/**", "tools/ticket.mjs", true],
    ["packages/cli/src/gate/**", "packages/cli/src/gate/run.ts", true],
    ["docs/**", "docs/architecture.md", true],
    ["tools/ticket/*.mjs", "tools/ticket/scope.test.mjs", true],
    ["packages/core/src/policy*", "packages/core/src/policy-paths.ts", true],
    ["**/scripts/**", ".agents/skills/verify-aletha/scripts/drive.mjs", true],
    ["Tools/x.mjs", "tools/**", true],
    ["tools/*/scope.mjs", "tools/ticket/*.mjs", true],
    ["src/*-a.ts", "src/b-*.ts", true],
    ["tools/**/x.mjs", "tools/x.mjs", true],
    ["**", "README.md", true],
    ["docs/x.md shared", "docs/x.md", true],
    ["packages/cli/src/map/**", "packages/cli/src/ratchet/**", false],
    ["packages/cli/src/gate/**", "packages/cli/src/gate.ts", false],
    ["tools/ticket.mjs", "tools/ticket/scope.mjs", false],
    ["docs/*.md", "docs/a/b.md", false],
    ["tools/ticket/*.mjs", "tools/ticket/tracker/index.mjs", false],
    ["tools/ticket/*.test.mjs", "tools/ticket/scope.mjs", false],
    ["src/a?.ts", "src/a.ts", false],
    ["packages/cli/src/program.ts shared", "packages/cli/src/program.ts shared", false],
  ];

  it.each(table)("%s with %s overlaps: %s", (a, b, overlaps) => {
    const left = entry(a);
    const right = entry(b);
    const expected = overlaps ? [{ a: left, b: right }] : [];
    expect(scopeOverlap([left], [right])).toEqual(expected);
    // Symmetric, and the glob verdict alone agrees unless both entries are shared.
    expect(scopeOverlap([right], [left])).toEqual(overlaps ? [{ a: right, b: left }] : []);
    if (!(left.shared && right.shared)) {
      expect(globsOverlap(left.glob, right.glob)).toBe(overlaps);
    }
  });

  it("returns every overlapping pair of two Scopes, in order, and nothing for disjoint ones", () => {
    const a = parseScope("- `tools/ticket/*.mjs`\n- `docs/**` shared: a row").entries;
    const b = parseScope(
      "- `tools/ticket/scope.mjs`\n- `docs/architecture.md`\n- `README.md`",
    ).entries;
    expect(scopeOverlap(a, b).map(({ a: x, b: y }) => `${x.glob} ∩ ${y.glob}`)).toEqual([
      "tools/ticket/*.mjs ∩ tools/ticket/scope.mjs",
      "docs/** ∩ docs/architecture.md",
    ]);
    expect(scopeOverlap(a, parseScope("- `packages/**`").entries)).toEqual([]);
  });

  it("folds case as glob.mjs's i flag does, so a path both globs match always overlaps", () => {
    // [a, b, a path glob.mjs matches with both], non-ASCII folds included.
    const shared = [
      ["docs/µ.md", "docs/μ.md", "docs/Μ.md"],
      ["ϑ", "θ", "Θ"],
      ["xΣ", "xσ", "xς"],
      ["İ", "?", "İ"],
      ["Tools/X.mjs", "tools/**", "tools/x.mjs"],
    ];
    for (const [a, b, path] of shared) {
      expect([firstMatch(path, [a]), firstMatch(path, [b])]).toEqual([a, b]);
      expect(globsOverlap(a, b)).toBe(true);
    }
    // The i flag keeps these apart (a non-ASCII letter never folds to ASCII), and so does overlap:
    // long s and the Kelvin sign.
    for (const [a, b] of [
      ["\u017f", "s"],
      ["\u212a", "k"],
    ]) {
      expect(firstMatch(a, [b])).toBeNull();
      expect(globsOverlap(a, b)).toBe(false);
    }
  });
});

describe("scopeReport: files outside Scope (#196)", () => {
  // The value `ship` passes: `bundleDir`, `.aletha/evidence/7/` with its trailing slash.
  const evidenceDir = bundleDir(7);
  const scope = [
    "- `tools/ticket/*.mjs` protected",
    "- `docs/architecture/ticket-tracker.md`",
    "- `.aletha/baseline.json` shared: only lowered",
  ].join("\n");
  const report = (files, text = scope) => scopeReport({ files, scope: text, evidenceDir });

  it("names each file outside Scope, one line per file", () => {
    const files = ["README.md", "docs/architecture/ticket-tracker.md", "tools/ticket/scope.mjs"];
    files.push("tools/ticket/tracker/index.mjs");
    expect(report(files)).toEqual({
      outside: ["README.md", "tools/ticket/tracker/index.mjs"],
      lines: [
        "ship: outside Scope: README.md",
        "ship: outside Scope: tools/ticket/tracker/index.mjs",
      ],
    });
  });

  it("reports nothing for a branch whose files are all inside Scope", () => {
    const files = ["tools/ticket/scope.mjs", ".aletha/baseline.json"];
    expect(report(files)).toEqual({ outside: [], lines: [] });
  });

  it("never reports the evidence bundle ship commits itself; another ticket's is outside Scope", () => {
    const files = [".aletha/evidence/7/criteria.json", ".aletha/evidence/7/summary.md"];
    expect(report(files)).toEqual({ outside: [], lines: [] });
    expect(report([".aletha/evidence/8/summary.md"]).outside).toEqual([
      ".aletha/evidence/8/summary.md",
    ]);
    // Without the trailing slash too.
    const files7 = [".aletha/evidence/7/P1.txt"];
    const bare = scopeReport({ files: files7, scope, evidenceDir: ".aletha/evidence/7" });
    expect(bare.outside).toEqual([]);
  });

  it("matches as the overlap check reads Scope: glob.mjs's subset, case ignored", () => {
    const text = "- `packages/**`\n- `Docs/*.md`";
    expect(report(["packages/core/src/a.ts", "docs/x.md", "docs/a/x.md"], text).outside).toEqual([
      "docs/a/x.md",
    ]);
  });

  it("does not compare a legacy prose Scope: one line says so", () => {
    const prose = "The ticket tool and its docs.";
    expect(report(["README.md"], prose)).toEqual({
      outside: [],
      lines: [
        `ship: outside Scope not checked: "## Scope" line "${prose}" is not ${FORMAT}; this ticket's Scope is not in the bullet grammar`,
      ],
    });
    const noSection = scopeReport({ files: ["README.md"], scope: undefined, evidenceDir });
    expect(noSection).toEqual({
      outside: [],
      lines: ['ship: outside Scope not checked: the ticket has no "## Scope"'],
    });
  });
});
