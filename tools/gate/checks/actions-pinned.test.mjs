import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../../lib/sh.mjs";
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
      "    uses: org/repo/.github/workflows/x.yml@main\r",
    ].join("\n");
    expect(workflowProblems(".github/workflows/x.yml", text)).toEqual([
      expect.stringMatching(/^\.github\/workflows\/x\.yml:6: actions\/setup-node@v7 is not pinned/),
      expect.stringMatching(/^\.github\/workflows\/x\.yml:9: org\/repo\/.+@main is not pinned/),
    ]);
  });

  it("fails closed on uses keys it cannot read as one block line", () => {
    for (const line of [
      "      - { uses: actions/checkout@v7 }",
      `      - { name: x, uses: actions/checkout@${SHA} }`,
      '      - "uses": actions/checkout@v7',
      "      - 'uses': actions/checkout@v7",
      "      - uses : actions/checkout@v7",
    ]) {
      expect(workflowProblems("w.yml", `steps:\n${line}\n`), line).toEqual([
        expect.stringMatching(/^w\.yml:2: a "uses" key this check cannot read/),
      ]);
    }
  });

  it("counts a lone CR as a line end", () => {
    const text = `steps:\r  - run: echo\r  - uses: actions/checkout@v7\r`;
    expect(workflowProblems("w.yml", text)).toEqual([
      expect.stringMatching(/^w\.yml:3: actions\/checkout@v7 is not pinned/),
    ]);
  });
});

describe("actions-pinned: check", () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function repo(files) {
    dir = mkdtempSync(join(tmpdir(), "trellis-actions-"));
    expect(run("git", ["init", "-q"], { cwd: dir }).code).toBe(0);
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
