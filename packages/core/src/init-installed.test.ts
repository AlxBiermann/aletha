import { describe, expect, it } from "vitest";
import {
  INSTALLED_PATH,
  InstalledError,
  fileState,
  parseInstalled,
  readInstalled,
  renderInstalled,
} from "./index.ts";
import type { InstalledEntry } from "./index.ts";

const A = `sha256:${"a".repeat(64)}`;
const B = `sha256:${"b".repeat(64)}`;
const C = `sha256:${"c".repeat(64)}`;

const manifest = {
  version: 1,
  inputs: { cli: "pnpm exec aletha", harnesses: ["claude", "omp"], repo: "acme/shop" },
  files: {
    "AGENTS.md": { written: null, rendered: A },
    ".aletha/gate.json": { written: B, rendered: B },
  },
};

function issuesOf(value: unknown): readonly string[] {
  try {
    parseInstalled(value);
  } catch (error) {
    if (error instanceof InstalledError) return error.issues;
    throw error;
  }
  throw new Error("expected parseInstalled to throw");
}

function readIssuesOf(text: string): readonly string[] {
  try {
    readInstalled(text);
  } catch (error) {
    if (error instanceof InstalledError) return error.issues;
    throw error;
  }
  throw new Error("expected readInstalled to throw");
}

describe("renderInstalled", () => {
  it("renders a manifest parseInstalled accepts back unchanged", () => {
    expect(INSTALLED_PATH).toBe(".aletha/installed.json");
    const text = renderInstalled(parseInstalled(manifest));
    expect(parseInstalled(JSON.parse(text))).toEqual(manifest);
  });

  it("gives the same bytes for the same manifest in any key and harness order", () => {
    const shuffled = {
      files: {
        ".aletha/gate.json": { rendered: B, written: B },
        "AGENTS.md": { rendered: A, written: null },
      },
      inputs: { repo: "acme/shop", harnesses: ["omp", "claude"], cli: "pnpm exec aletha" },
      version: 1,
    };
    const text = renderInstalled(parseInstalled(manifest));
    expect(renderInstalled(parseInstalled(shuffled))).toBe(text);
    expect(text).toBe(
      [
        "{",
        '  "version": 1,',
        '  "inputs": {',
        '    "cli": "pnpm exec aletha",',
        '    "harnesses": [',
        '      "claude",',
        '      "omp"',
        "    ],",
        '    "repo": "acme/shop"',
        "  },",
        '  "files": {',
        '    ".aletha/gate.json": {',
        `      "written": "${B}",`,
        `      "rendered": "${B}"`,
        "    },",
        '    "AGENTS.md": {',
        '      "written": null,',
        `      "rendered": "${A}"`,
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });
});

describe("parseInstalled", () => {
  it("accepts a manifest without a repo and without files", () => {
    const empty = {
      version: 1,
      inputs: { cli: "npx aletha", harnesses: [], repo: null },
      files: {},
    };
    expect(parseInstalled(empty)).toEqual(empty);
  });

  it("refuses one line per key: version, hash, path, harness, cli and an unknown key", () => {
    expect(
      issuesOf({
        version: 2,
        inputs: { cli: "pnpm exec aletha\nrm -rf /", harnesses: ["vim"], repo: "acme/shop" },
        files: {
          "AGENTS.md": { written: `md5:${"a".repeat(32)}`, rendered: A },
          "../x": { written: null, rendered: A },
        },
        extra: true,
      }),
    ).toEqual([
      "version: expected 1",
      "inputs.cli: expected the one line that runs aletha: not blank, no control character",
      "inputs.harnesses[0]: expected one of claude, omp, cursor, codex",
      'files["AGENTS.md"].written: expected sha256: and 64 lower-case hex digits',
      'files["../x"]: the path holds a . or .. segment',
      "extra: unknown key",
    ]);
  });

  it("refuses absolute, empty and empty-segment paths, a blank cli, a bad repo and a repeated harness", () => {
    expect(
      issuesOf({
        version: 1,
        inputs: { cli: "  ", harnesses: ["omp", "omp"], repo: "shop" },
        files: {
          "/etc/passwd": { written: null, rendered: A },
          "": { written: null, rendered: A },
          "a//b": { written: null, rendered: A },
          "a/./b": { written: null, rendered: A },
          "a/": { written: null, rendered: A },
          "docs/x.md": { written: null, rendered: A, template: "x" },
        },
      }),
    ).toEqual([
      "inputs.cli: expected the one line that runs aletha: not blank, no control character",
      "inputs.harnesses: a harness is named twice",
      "inputs.repo: expected <owner>/<repo> of letters, digits, _, . and -, neither . or ..",
      'files["/etc/passwd"]: the path is absolute: expected one relative to the root',
      'files[""]: the path is empty',
      'files["a//b"]: the path holds an empty segment',
      'files["a/./b"]: the path holds a . or .. segment',
      'files["a/"]: the path holds an empty segment',
      'files["docs/x.md"].template: unknown key',
    ]);
  });

  it("refuses a cli with a control character or a line or paragraph separator, as init's --cli", () => {
    const cases = ["npx aletha\u2028rm -rf .", "npx aletha\u2029x", "npx\0aletha", "npx\u0085x"];
    for (const cli of [
      ...cases,
      "npx\u001b[2Jaletha",
      "npx\u000baletha",
      "npx\faletha",
      "npx\taletha",
    ]) {
      expect(issuesOf({ ...manifest, inputs: { ...manifest.inputs, cli } })).toEqual([
        "inputs.cli: expected the one line that runs aletha: not blank, no control character",
      ]);
    }
  });

  it("refuses a repo with characters GitHub names do not hold or a . or .. part, as init's --repo", () => {
    for (const repo of ["a$(id)/b`x`", "../..", "./x", "a/.", "acme/.."]) {
      expect(issuesOf({ ...manifest, inputs: { ...manifest.inputs, repo } })).toEqual([
        "inputs.repo: expected <owner>/<repo> of letters, digits, _, . and -, neither . or ..",
      ]);
    }
    expect(
      parseInstalled({ ...manifest, inputs: { ...manifest.inputs, repo: "a.b/..c" } }).inputs.repo,
    ).toBe("a.b/..c");
  });

  it("refuses path keys with a backslash, a control character, a .git segment or __proto__", () => {
    const entry = { written: null, rendered: A };
    const paths = ["__proto__", "a\\b", "a\0b", "a\nb", "a\u007fb", ".git/x", "x/.GIT/config"];
    const files = Object.fromEntries(paths.map((path) => [path, entry]));
    expect(issuesOf({ ...manifest, files })).toEqual([
      'files["__proto__"]: the path __proto__ is no file Aletha writes',
      'files["a\\\\b"]: the path holds a backslash: separate segments with /',
      'files["a\\u0000b"]: the path holds a control character',
      'files["a\\nb"]: the path holds a control character',
      'files["a\u007fb"]: the path holds a control character',
      'files[".git/x"]: the path is inside .git',
      'files["x/.GIT/config"]: the path is inside .git',
    ]);
  });

  it("readInstalled reads a manifest in any formatting", () => {
    const text = renderInstalled(parseInstalled(manifest));
    expect(readInstalled(JSON.stringify(JSON.parse(text)))).toEqual(manifest);
    expect(readInstalled(text.replaceAll("\n", "\r\n    "))).toEqual(manifest);
  });

  it("readInstalled refuses a key an object holds twice, naming its place", () => {
    const text = `{"version":1,"inputs":{"cli":"npx aletha","harnesses":[],"repo":null},"files":{"AGENTS.md":{"written":"${A}","rendered":"${A}","written":"${B}"}}}`;
    expect(readIssuesOf(text)).toEqual(['files["AGENTS.md"].written: the key appears twice']);
    expect(readIssuesOf('{"version":1,"version":1}')).toEqual(["version: the key appears twice"]);
    expect(readIssuesOf('[{"a\\"b":1},{"a\\"b":1,"a\\"b":2}]')).toEqual([
      '[1]["a\\"b"]: the key appears twice',
    ]);
  });

  it("readInstalled refuses a text that is not JSON or longer than 1048576 characters", () => {
    expect(readIssuesOf("{")).toEqual([expect.stringMatching(/^\(root\): not JSON: /)]);
    expect(readIssuesOf(" ".repeat(1_048_577))).toEqual(["(root): longer than 1048576 characters"]);
  });

  it("refuses what is not an object", () => {
    expect(issuesOf(null)).toEqual([expect.stringMatching(/^\(root\): /)]);
  });
});

describe("fileState", () => {
  const recorded: InstalledEntry = { written: A, rendered: A };

  it("is current when the file is what this Aletha renders", () => {
    expect(fileState({ entry: recorded, present: B, rendered: B })).toEqual({
      state: "current",
      behind: false,
    });
    expect(fileState({ entry: undefined, present: B, rendered: B })).toEqual({
      state: "current",
      behind: false,
    });
  });

  it("reports a recorded file deleted on purpose as deleted locally, not behind", () => {
    expect(fileState({ entry: recorded, present: null, rendered: B })).toEqual({
      state: "deleted locally",
      behind: false,
    });
  });

  it("creates an absent file without a record, behind", () => {
    expect(fileState({ entry: undefined, present: null, rendered: B })).toEqual({
      state: "will be created",
      behind: true,
    });
  });

  it("replaces a file still as Aletha wrote it, behind", () => {
    expect(fileState({ entry: recorded, present: A, rendered: B })).toEqual({
      state: "will be replaced",
      behind: true,
    });
  });

  it("counts a file without a record that differs from the template as changed locally, behind", () => {
    expect(fileState({ entry: undefined, present: C, rendered: B })).toEqual({
      state: "changed locally",
      behind: true,
    });
    expect(fileState({ entry: { written: null, rendered: A }, present: C, rendered: B })).toEqual({
      state: "changed locally",
      behind: true,
    });
  });

  it("keeps a changed file behind until its entry records the new rendering as shown", () => {
    expect(fileState({ entry: recorded, present: C, rendered: B })).toEqual({
      state: "changed locally",
      behind: true,
    });
    expect(fileState({ entry: { written: A, rendered: B }, present: C, rendered: B })).toEqual({
      state: "changed locally",
      behind: false,
    });
  });
});
