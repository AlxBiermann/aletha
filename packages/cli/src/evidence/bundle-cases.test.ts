import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { evidenceBundlePath, evidenceDir } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import { readBundle } from "./bundle.ts";
import { EvidenceFailure } from "./repo.ts";

// The product's reader gives its verdict on each shared case, `tools/lib/evidence-bundle.test.mjs`
// gives Stage 0's on the same cases (`fixtures/evidence/cases/README.md` says how a case is named
// and read), and every record this repository holds pins both readers to each other. core stays
// pure, so the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CASES = join(REPO_ROOT, "fixtures/evidence/cases");
/** `<key.path>--<defect>[--core-only]`: the key path or folder entry the readers must name. */
const CASE_NAME = /^(.+?)--[a-z0-9-]+?(--core-only)?$/;
/** Key paths Stage 0 does not read: only there may the product alone reject a case. */
const CORE_ONLY_KEY = /^(?:bundle|runs\.\d+|runs\.\d+\.artifacts(?:\.\d+(?:\.\w+)?)?)$/;
/** The issue a case is read as when its own `issue` is no positive integer. */
const DEFAULT_ISSUE = 7;
/** This reader's name in the README's `## Skipped` entries. */
const READER = "the product";
const SKIPPED_ENTRY = /^- `((?:valid|invalid)\/[^`]+)` wrong in (Stage 0|the product) /gm;

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(
  pathToFileURL(join(REPO_ROOT, "tools/lib/evidence-bundle.mjs")).href
)) as { readBundle: (root: string, issue: number) => { bundle: unknown; errors: string[] } };

/** The README's `## Skipped` entries, each `{ path, reader }` with the reader in the wrong. */
function skippedCases(): { path: string; reader: string }[] {
  const readme = readFileSync(join(CASES, "README.md"), "utf8");
  const section = readme.split(/^## /m).find((part) => part.startsWith("Skipped\n")) ?? "";
  return [...section.matchAll(SKIPPED_ENTRY)].map(([, path = "", reader = ""]) => ({
    path,
    reader,
  }));
}

/** Cases this reader gets wrong until their ticket fixes it; the other reader still runs them. */
const WRONG_HERE = skippedCases()
  .filter(({ reader }) => reader === READER)
  .map(({ path }) => path);

function caseNames(kind: "valid" | "invalid"): string[] {
  return readdirSync(join(CASES, kind), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !WRONG_HERE.includes(`${kind}/${e.name}`))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

/** The case's own `issue` when it is a positive integer, else `DEFAULT_ISSUE`. */
function caseIssue(json: unknown): number {
  const issue = typeof json === "object" && json !== null && "issue" in json ? json.issue : null;
  return typeof issue === "number" && Number.isSafeInteger(issue) && issue > 0
    ? issue
    : DEFAULT_ISSUE;
}

const IN_FOLDER = /^\.trellis\/evidence\/\d+\/([^:/]+): unexpected /;
const MISSING_TRANSCRIPT = /: transcript \S+\/(P\d+\.txt) is missing$/;
const IN_BUNDLE = /^\.trellis\/evidence\/\d+\/evidence\.json: ([^:]+): /;

/** The key path (`bundle` for the whole document) or folder entry a product issue names. */
function keyPathOf(issue: string): string {
  const named = (IN_FOLDER.exec(issue) ??
    MISSING_TRANSCRIPT.exec(issue) ??
    IN_BUNDLE.exec(issue))?.[1];
  if (named === undefined) throw new Error(`unexpected issue: ${issue}`);
  return named === "(root)" ? "bundle" : named;
}

/** The key paths the product's reader names when it refuses the bundle of `issue` at `root`. */
function rejectedKeyPaths(root: string, issue: number): string[] {
  try {
    readBundle(root, issue);
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    const issues = error.message.split("\n").filter((line) => line.startsWith("  "));
    return [...new Set(issues.map((line) => keyPathOf(line.trim())))];
  }
  throw new Error("expected readBundle to refuse the bundle");
}

/** Whether the product's reader accepts the bundle of `issue` at `root`. */
function accepts(root: string, issue: number): boolean {
  try {
    readBundle(root, issue);
    return true;
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    return false;
  }
}

describe("evidence cases", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** Copies a case to `.trellis/evidence/<issue>/` of a temp root, where `readBundle` reads it. */
  function loadCase(kind: "valid" | "invalid", name: string) {
    const dir = join(CASES, kind, name);
    const json = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8")) as unknown;
    const issue = caseIssue(json);
    const root = mkdtempSync(join(tmpdir(), "trellis-bundle-case-"));
    roots.push(root);
    cpSync(dir, join(root, evidenceDir(issue)), { recursive: true });
    return { root, issue, json };
  }

  it.each(caseNames("valid"))("accepts valid/%s unchanged", (name) => {
    const { root, issue, json } = loadCase("valid", name);
    expect(readBundle(root, issue)).toEqual(json);
  });

  // `--core-only` cases too: Stage 0 accepts those, the product rejects them.
  it.each(caseNames("invalid"))("rejects invalid/%s and names its key path", (name) => {
    const [, keyPath, coreOnly] = CASE_NAME.exec(name) ?? [];
    expect(keyPath, `${name} must be named <key.path>--<defect>[--core-only]`).toBeDefined();
    const readByStage0 = coreOnly !== undefined && !CORE_ONLY_KEY.test(keyPath ?? "");
    expect(readByStage0, `${name}: Stage 0 reads ${String(keyPath)}; not core-only`).toBe(false);
    const { root, issue } = loadCase("invalid", name);
    expect(rejectedKeyPaths(root, issue)).toEqual([keyPath]);
  });

  // An entry stays listed only while the product still gets its case wrong: the fix must remove it.
  it.each(WRONG_HERE)("still gets %s wrong until its ticket fixes the product", (path) => {
    const [kind, name = ""] = path.split("/");
    const { root, issue } = loadCase(kind === "valid" ? "valid" : "invalid", name);
    expect(accepts(root, issue)).toBe(kind === "invalid");
  });
});

const RECORDS = readdirSync(join(REPO_ROOT, ".trellis/evidence"), { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^\d+$/.test(e.name))
  .map((e) => Number(e.name))
  .filter((issue) => existsSync(join(REPO_ROOT, evidenceBundlePath(issue))))
  .sort((a, b) => a - b);

// Only a branch's own record is judged (#229), but both readers must still parse every record
// they list, the ones recorded before `changeHash` (#155) too.
describe("records of this repository", () => {
  it.each(RECORDS)("both readers accept the record of #%i", (issue) => {
    expect(stage0.readBundle(REPO_ROOT, issue).errors).toEqual([]);
    expect(readBundle(REPO_ROOT, issue)?.issue).toBe(issue);
  });

  it("still holds records whose runs carry no changeHash", () => {
    const old = RECORDS.filter((issue) =>
      readBundle(REPO_ROOT, issue)?.runs.some((run) => run.changeHash === undefined),
    );
    expect(old.length).toBeGreaterThan(0);
  });
});
