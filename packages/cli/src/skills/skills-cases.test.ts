import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lintSkills } from "./lint.ts";

// `aletha skills lint` on every shared case: a valid case is accepted, an invalid one refused with
// exactly its `expected.txt`. The gate row `skills` runs the product since #599; Stage 0's check,
// which these cases pinned too, is gone. See the cases README.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CASES = "fixtures/skills/cases";
const RULES = ["skill-md", "frontmatter", "name", "description", "body"];

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir, removed after the file's tests. */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-skills-cases-"));
  temps.push(dir);
  return dir;
}

function caseNames(kind: "valid" | "invalid"): string[] {
  return readdirSync(join(REPO_ROOT, CASES, kind)).sort();
}

/** The lines of a case's `expected.txt`; null when the file does not exist. */
function caseLines(kind: string, name: string): string[] | null {
  const path = join(REPO_ROOT, CASES, kind, name, "expected.txt");
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/** The product's finding lines for the skills directory `dir` (repo-relative), without it. */
function productLines(dir: string): { code: number; lines: string[] } {
  const result = lintSkills(REPO_ROOT, dir, REPO_ROOT);
  return { code: result.code, lines: result.findings.map((line) => line.replace(`${dir}/`, "")) };
}

describe("skill folder cases", () => {
  it.each(caseNames("valid"))("P4: the product accepts valid/%s", (name) => {
    expect(productLines(`${CASES}/valid/${name}`)).toEqual({ code: 0, lines: [] });
  });

  it.each(caseNames("invalid"))("P4: the product refuses invalid/%s as pinned", (name) => {
    expect(RULES, `case ${name} is named <rule>--<defect>`).toContain(name.split("--")[0]);
    const expected = caseLines("invalid", name);
    expect(expected, "an invalid case has a non-empty expected.txt").not.toEqual(null);
    expect(expected).not.toEqual([]);
    const dir = `${CASES}/invalid/${name}`;
    expect(productLines(`${CASES}/invalid/${name}`)).toEqual({ code: 1, lines: expected });
  });

  // Built here: Prettier rewrites the lone opening `---` of an unclosed frontmatter as `***`.
  it("P4: the product refuses an unclosed frontmatter with its line", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "unclosed"));
    writeFileSync(
      join(dir, "unclosed/SKILL.md"),
      "---\nname: unclosed\ndescription: Does work. Use when asked.\n\n# Unclosed\n",
    );
    expect(lintSkills(dir, ".", dir).findings).toEqual([
      "unclosed/SKILL.md: line 1: frontmatter is not closed by a `---` line",
    ]);
  });

  it("P4: the product accepts this repository's skills", () => {
    const product = lintSkills(REPO_ROOT, undefined, REPO_ROOT);
    expect(product.findings).toEqual([]);
    expect(product.summary).toMatch(/^skills ok: [1-9]\d* skill\(s\)$/);
  });
});
