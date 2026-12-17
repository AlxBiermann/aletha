import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { check, pinnedFiles, usesProblem, workflowProblems } from "./actions-pinned.mjs";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

describe("actions-pinned: usesProblem", () => {
  it("passes a pinned action, a pinned subpath action, a local action and a docker digest", () => {
    expect(usesProblem(`actions/checkout@${SHA} # v7.0.1`)).toBeNull();
    expect(usesProblem(`"actions/checkout@${SHA}" # v7`)).toBeNull();
    expect(usesProblem(`github/codeql-action/init@${SHA} # v3.1.0`)).toBeNull();
    expect(usesProblem(`org/repo/.github/workflows/ci.yml@${SHA} # v1`)).toBeNull();
    expect(usesProblem("./.github/actions/setup")).toBeNull();
    expect(usesProblem(`docker://alpine@sha256:${"a1".repeat(32)}`)).toBeNull();
  });

  it("rejects a tag, a branch, a short SHA and a docker tag", () => {
    for (const ref of [
      "actions/checkout@v7",
      "actions/checkout@main",
      `actions/checkout@${SHA.slice(0, 7)}`,
      `actions/checkout@${SHA.toUpperCase()}`,
      "actions/checkout",
      "docker://alpine:3.20",
    ]) {
      expect(usesProblem(`${ref} # v7`), ref).toContain(`${ref} is not pinned to a commit SHA`);
    }
  });

  it("rejects a SHA without the tag comment", () => {
    expect(usesProblem(`actions/checkout@${SHA}`)).toContain('no trailing "# <tag>" comment');
    expect(usesProblem(`actions/checkout@${SHA} #`)).toContain('no trailing "# <tag>" comment');
    expect(usesProblem(`actions/checkout@${SHA} v7`)).toContain('followed by "v7"');
  });
});

describe("actions-pinned: workflowProblems", () => {
  const firstProblem = (yaml) => workflowProblems("w.yml", `steps:\n${yaml}\n`)[0] ?? "";

  it("names file and line of every unpinned uses", () => {
    const text = [
      "jobs:",
      "  a:",
      "    steps:",
      `      - uses: actions/checkout@${SHA} # v7.0.1`,
      "      - name: setup",
      "        uses: actions/setup-node@v7",
      "      # uses: actions/checkout@v7 in a comment is not a step",
      "  b:",
      "    uses: org/repo/.github/workflows/x.yml@main\r\n",
    ].join("\n");
    expect(workflowProblems(".github/workflows/x.yml", text)).toEqual([
      expect.stringMatching(/^\.github\/workflows\/x\.yml:6: actions\/setup-node@v7 is not pinned/),
      expect.stringMatching(/^\.github\/workflows\/x\.yml:9: org\/repo\/.+@main is not pinned/),
    ]);
  });

  it("reports every line outside its grammar, with what to rewrite", () => {
    const cases = [
      ["      - { uses: actions/checkout@v7 }", "a flow mapping"],
      [`      - { name: x, uses: actions/checkout@${SHA} }`, "a flow mapping"],
      ["      - {env: {A: it's}, name: \"o'}} # \", uses: evil/action@v1}", "a flow mapping"],
      ['{"steps":*s}', "a line that is neither"],
      ["      - { name: x,\n          uses: actions/checkout@v7 }", "a flow mapping"],
      ['      - "uses": actions/checkout@v7', "a quoted key; write the key unquoted"],
      ["      - 'uses': actions/checkout@v7", "a quoted key; write the key unquoted"],
      ['"on": push', "a quoted key; write the key unquoted"],
      ["      - uses : actions/checkout@v7", 'contains ": "'],
      ["      - Uses: actions/checkout@v7", 'a "Uses" key'],
      ["    steps: [uses: actions/checkout@v7]", 'write one "- item" line each'],
      ['      - "u\\x73es": actions/checkout@v7', "a backslash escape"],
      ["      - ? uses\n        : actions/checkout@v7", 'YAML indicator "?"'],
      ["x: &k uses\n      - *k : actions/checkout@v7", 'YAML indicator "&"'],
      ["      - *k", 'YAML indicator "*"'],
      ["      - !!str uses: actions/checkout@v7", 'YAML indicator "!"'],
      ['      - name: "a\n# b", uses: actions/checkout@v7', "does not close; close it"],
      ["      - name: 'a\n# b', uses: actions/checkout@v7", "does not close; close it"],
      ["  name:\n    |\n    CI\n  uses: actions/checkout@v7", "a line that is neither"],
      [`      - uses: actions/checkout@${SHA}\u00a0#v1`, "non-ASCII character"],
      ["\u00a0# not a comment to YAML\n  - uses: actions/checkout@v7", "non-ASCII character"],
      ["\t- uses: actions/checkout@v7", "a tab"],
      ["  name: a\u0007b", "control or non-ASCII character"],
      ["--- {uses: a/b@v1}", "a line that is neither"],
      ["--- |", "a line that is neither"],
      ["  ---", "a line that is neither"],
      ["  run: | x", "text after the value"],
      ["  run: |0", "text after the value"],
      ["  name: a:", 'ends in ":"'],
      ...["%", "@", "`", "-x", ",", "]", "}", ":x"].map((v) => [
        `  name: ${v}`,
        `YAML indicator "${v[0]}"`,
      ]),
    ];
    for (const [yaml, problem] of cases) expect(firstProblem(yaml), yaml).toContain(problem);
  });

  it("reports a line that continues the scalar value above it", () => {
    const digest = `docker://alpine@sha256:${"a1".repeat(32)}`;
    for (const next of ["      - evil", "     more", "      -", "      ---"]) {
      expect(workflowProblems("w.yml", `steps:\n  - uses: ${digest}\n${next}\n`), next).toEqual([
        expect.stringMatching(/^w\.yml:3: a line indented under a scalar value continues/),
      ]);
    }
    expect(workflowProblems("w.yml", "steps:\n  - name: x\n    # c\n    run: y\n")).toEqual([]);
    for (const gap of ["", "   ", "    # c"]) {
      const text = `steps:\n  - uses: ${digest}\n${gap}\n      - evil\n`;
      expect(workflowProblems("w.yml", text), JSON.stringify(gap)).toEqual([
        expect.stringMatching(/^w\.yml:4: a line indented under a scalar value continues/),
      ]);
    }
    expect(firstProblem('name:\n  "CI gate"')).toContain('neither "key: value" nor "- value"');
  });

  it("reports a block scalar line indented less than the first one", () => {
    const text = "steps:\n  - run: |\n            echo\n         :\n          uses: evil/a@v1\n";
    expect(workflowProblems("w.yml", text)).toEqual([
      expect.stringMatching(/^w\.yml:4: a block scalar line indented less than its first line/),
      expect.stringMatching(/^w\.yml:5: a block scalar line indented less than its first line/),
    ]);
  });

  it("reads the lines after a refused character as structure", () => {
    const text = "steps:\n  - run: |\n      echo\u2028\n      uses: actions/checkout@v7\n";
    expect(workflowProblems("w.yml", text)).toEqual([
      expect.stringMatching(/^w\.yml:3: .*YAML parsers disagree on it/),
      expect.stringMatching(/^w\.yml:4: actions\/checkout@v7 is not pinned/),
    ]);
  });

  it("ends a block scalar opened in a nested sequence at its dash column", () => {
    const text = "steps:\n  - - |\n      text\n    - uses: actions/checkout@v7\n";
    expect(workflowProblems("w.yml", text)).toEqual([
      expect.stringMatching(/^w\.yml:4: actions\/checkout@v7 is not pinned/),
    ]);
  });

  it("refuses characters YAML parsers disagree on, inside block scalars too", () => {
    for (const char of ["\r", "\u0085", "\u2028", "\u2029", "\0", "\uFFFD", "\uFEFF"]) {
      const text = `steps:\n  - run: |\n      # c${char}  x: |\n  - uses: actions/checkout@v7\n`;
      expect(workflowProblems("w.yml", text), JSON.stringify(char)).toEqual([
        expect.stringMatching(/^w\.yml:3: .*YAML parsers disagree on it/),
        expect.stringMatching(/^w\.yml:4: actions\/checkout@v7 is not pinned/),
      ]);
    }
    expect(workflowProblems("w.yml", "\uFEFFsteps:\n")).toEqual([]);
  });

  it("reads block scalars as text and checks the keys after them", () => {
    const text = [
      "steps:",
      "  - run: |",
      '      echo "uses: actions/checkout@v7 \\" [ { & *"',
      "      # uses: in a script comment",
      "    uses: actions/checkout@v7",
      "  - name: >-",
      "      folded uses text",
      "  - |",
      "    - uses: in a sequence block scalar",
      "  - uses: actions/setup-node@v7",
    ].join("\n");
    expect(workflowProblems("w.yml", text)).toEqual([
      expect.stringMatching(/^w\.yml:5: actions\/checkout@v7 is not pinned/),
      expect.stringMatching(/^w\.yml:10: actions\/setup-node@v7 is not pinned/),
    ]);
  });

  it("passes the YAML the workflows use", () => {
    const text = [
      "---",
      "on:",
      "  push:",
      "    branches: [main]",
      "    paths: ['**/*.md', \"x\"]",
      "jobs:",
      "  a:",
      "    if: ${{ !cancelled() && github.ref == 'refs/heads/main' }}",
      "    name: Don't skip, reuses causes # it's a comment with uses: in it",
      "    env:",
      '      RESULTS: "gate: # not a comment"',
      "    steps:",
      "      -",
      "        run: |+2",
      "            echo",
      "      - with:",
      "          ref: ${{ github.event.pull_request.head.sha || github.sha }}",
      "      - main",
    ].join("\n");
    expect(workflowProblems("w.yml", text)).toEqual([]);
  });
});

describe("actions-pinned: check", () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function repo(files) {
    dir = mkdtempSync(join(tmpdir(), "aletha-actions-"));
    initScratchGit({ cwd: dir, env: process.env, quiet: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return dir;
  }

  it("reads workflows and action definitions, and skips without any", () => {
    const root = repo({
      ".github/workflows/a.yml": `steps:\n  - uses: actions/checkout@${SHA} # v7\n`,
      ".github/workflows/b.yaml": "steps:\n  - uses: actions/checkout@v7\n",
      ".github/workflows/notes.txt": "uses: actions/checkout@v7\n",
      ".github/actions/setup/action.yml": "runs:\n  steps:\n    - uses: actions/setup-node@v7\n",
    });
    expect(check(root)).toEqual({
      status: "fail",
      output: [
        ".github/actions/setup/action.yml:3: actions/setup-node@v7 is not pinned to a commit SHA; pin <owner>/<repo>@<40-hex commit sha> # <tag>",
        ".github/workflows/b.yaml:2: actions/checkout@v7 is not pinned to a commit SHA; pin <owner>/<repo>@<40-hex commit sha> # <tag>",
      ].join("\n"),
    });
    expect(check(repo({ "README.md": "x\n" })).status).toBe("skip");
  });

  it("selects workflow files and action definitions only", () => {
    expect(
      pinnedFiles([
        ".github/workflows/a.yml",
        ".github/workflows/sub/b.yml",
        ".github/workflows/c.json",
        "x/action.yaml",
        "x/my-action.yml",
      ]),
    ).toEqual([".github/workflows/a.yml", "x/action.yaml"]);
  });
});
