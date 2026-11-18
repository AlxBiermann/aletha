import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parsePolicy, protectedFiles } from "@trellis/core";
import type { ProtectedFile } from "@trellis/core";
import { describe, expect, it } from "vitest";
import { displayName, parseFileList } from "./protected-paths.ts";

// The product matcher must give Stage 0's verdict on every input: CI's `protected-paths` job still
// runs Stage 0. The shared cases pin both to the expected first match; the repo policy run pins
// them to each other. core stays pure, so the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

interface Group {
  name: string;
  patterns: string[];
  cases: { file: string; match: string | null }[];
}

const { groups } = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/protected-paths/cases.json"), "utf8"),
) as { groups: Group[] };

// The `--files-from` list format and the hit-line display, shared with Stage 0 the same way.
const { lists, names } = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/protected-paths/lists.json"), "utf8"),
) as {
  lists: { name: string; nul: boolean; list: string; files?: string[]; error?: string }[];
  names: { file: string; shown: string }[];
};

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(
  pathToFileURL(join(REPO_ROOT, "tools/gate/checks/protected-paths.mjs")).href
)) as {
  protectedFiles: (files: string[], policy: { protectedPaths: string[] }) => ProtectedFile[];
  parseFileList: (text: string, nul: boolean) => string[];
  displayName: (file: string) => string;
};

const repoPatterns = parsePolicy(
  JSON.parse(readFileSync(join(REPO_ROOT, ".trellis/policy.json"), "utf8")),
).protectedPaths;

/** The first matching pattern of each file, or null, from a `protectedFiles` result. */
function verdicts(files: readonly string[], hits: readonly ProtectedFile[]): (string | null)[] {
  const byFile = new Map(hits.map((hit) => [hit.file, hit.pattern]));
  return files.map((file) => byFile.get(file) ?? null);
}

describe.each(groups)("shared cases: $name", ({ patterns, cases }) => {
  const files = cases.map((c) => c.file);
  const expected = cases.map((c) => c.match);

  it("product matcher gives the expected first match", () => {
    expect(verdicts(files, protectedFiles(files, patterns))).toEqual(expected);
  });

  it("Stage 0 matcher gives the expected first match", () => {
    expect(verdicts(files, stage0.protectedFiles(files, { protectedPaths: patterns }))).toEqual(
      expected,
    );
  });
});

describe("repo policy", () => {
  it("product and Stage 0 agree on every shared case file", () => {
    const files = [...new Set(groups.flatMap((group) => group.cases.map((c) => c.file)))];
    const product = protectedFiles(files, repoPatterns);
    expect(product.length).toBeGreaterThan(0);
    expect(product).toEqual(stage0.protectedFiles(files, { protectedPaths: repoPatterns }));
  });
});

describe.each(lists)("shared list: $name", ({ nul, list, files, error }) => {
  it("product parses the expected paths or rejects the list", () => {
    const parse = () => parseFileList(list, nul);
    if (error === undefined) expect(parse()).toEqual(files);
    else expect(parse).toThrow(error);
  });

  it("Stage 0 parses the expected paths or rejects the list", () => {
    const parse = () => stage0.parseFileList(list, nul);
    if (error === undefined) expect(parse()).toEqual(files);
    else expect(parse).toThrow(error);
  });
});

describe("shared names: hit-line display", () => {
  it.each(names)("product shows $shown", ({ file, shown }) => {
    expect(displayName(file)).toBe(shown);
  });

  it.each(names)("Stage 0 shows $shown", ({ file, shown }) => {
    expect(stage0.displayName(file)).toBe(shown);
  });

  it("a shown name is one line, and a quoted one parses back to the name", () => {
    for (const { file, shown } of names) {
      expect(shown).not.toMatch(/[\n\r\u2028\u2029]/);
      if (shown !== file) expect(JSON.parse(shown)).toBe(file);
    }
  });
});
