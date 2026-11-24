import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { lintSkills } from "./lint.ts";

// `trellis skills lint` must give Stage 0's verdict and words on every shared case while the gate
// check `skills` still runs Stage 0 (#248): each case runs through Stage 0's `check` and through
// the product, and both outputs are pinned, so neither side drifts. See the cases README.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CASES = "fixtures/skills/cases";
const RULES = ["skill-md", "frontmatter", "name", "description", "body"];

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(
  pathToFileURL(join(REPO_ROOT, "tools/gate/checks/skills.mjs")).href
)) as { check: (root: string) => { status: "pass" | "fail"; output: string } };

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir, removed after the file's tests. */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "trellis-skills-cases-"));
  temps.push(dir);
  return dir;
}

function caseNames(kind: "valid" | "invalid"): string[] {
  return readdirSync(join(REPO_ROOT, CASES, kind)).sort();
}

/** The lines of a case's `expected.txt` or `stage0.txt`; null when the file does not exist. */
function caseLines(kind: string, name: string, file: string): string[] | null {
  const path = join(REPO_ROOT, CASES, kind, name, file);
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

/** Stage 0's lines for the skills directory `dir` (absolute), run as a repo's `.agents/skills`. */
function stage0Lines(dir: string): string[] {
  const root = tempDir();
  mkdirSync(join(root, ".agents"));
  symlinkSync(dir, join(root, ".agents/skills"));
  const { status, output } = stage0.check(root);
  return status === "pass"
    ? []
    : output.split("\n").map((line) => line.replace(".agents/skills/", ""));
}

/** The cases the README lists under "Differences", as `<kind>/<name>`. */
function listedDifferences(): string[] {
  const readme = readFileSync(join(REPO_ROOT, CASES, "README.md"), "utf8");
  const section = readme.split("\n## Differences\n")[1] ?? "";
  return [...section.matchAll(/^- `((?:valid|invalid)\/[^`]+)`/gm)].map((match) => match[1] ?? "");
}

describe("skill folder cases", () => {
  it.each(caseNames("valid"))("P4: the product accepts valid/%s, Stage 0 as pinned", (name) => {
    const dir = `${CASES}/valid/${name}`;
    expect(productLines(dir)).toEqual({ code: 0, lines: [] });
    expect(stage0Lines(join(REPO_ROOT, dir))).toEqual(caseLines("valid", name, "stage0.txt") ?? []);
  });

  it.each(caseNames("invalid"))("P4: product and Stage 0 refuse invalid/%s as pinned", (name) => {
    expect(RULES, `case ${name} is named <rule>--<defect>`).toContain(name.split("--")[0]);
    const expected = caseLines("invalid", name, "expected.txt");
    expect(expected, "an invalid case has a non-empty expected.txt").not.toEqual(null);
    expect(expected).not.toEqual([]);
    const dir = `${CASES}/invalid/${name}`;
    expect(productLines(dir)).toEqual({ code: 1, lines: expected });
    expect(stage0Lines(join(REPO_ROOT, dir))).toEqual(
      caseLines("invalid", name, "stage0.txt") ?? expected,
    );
  });

  it("P4: the README lists exactly the cases where Stage 0 differs", () => {
    const pinned = (["valid", "invalid"] as const).flatMap((kind) =>
      caseNames(kind)
        .filter((name) => caseLines(kind, name, "stage0.txt") !== null)
        .map((name) => `${kind}/${name}`),
    );
    expect(listedDifferences().sort()).toEqual(pinned.sort());
  });

  // Built here: Prettier rewrites the lone opening `---` of an unclosed frontmatter as `***`.
  it("P4: both refuse an unclosed frontmatter, the product with its line", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "unclosed"));
    writeFileSync(
      join(dir, "unclosed/SKILL.md"),
      "---\nname: unclosed\ndescription: Does work. Use when asked.\n\n# Unclosed\n",
    );
    expect(lintSkills(dir, ".", dir).findings).toEqual([
      "unclosed/SKILL.md: line 1: frontmatter is not closed by a `---` line",
    ]);
    expect(stage0Lines(dir)).toEqual([
      "unclosed/SKILL.md: frontmatter is not closed by a `---` line",
    ]);
  });

  it("P4: product and Stage 0 accept this repository's skills, the same count", () => {
    const product = lintSkills(REPO_ROOT, undefined, REPO_ROOT);
    const { status, output } = stage0.check(REPO_ROOT);
    expect(status).toBe("pass");
    expect(product.findings).toEqual([]);
    expect(product.summary).toBe(`skills ok: ${output.replace(" skills ok", "")} skill(s)`);
  });
});
