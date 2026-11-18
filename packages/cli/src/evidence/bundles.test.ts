import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBundle } from "./bundle.ts";

// The bundles `tools/evidence.mjs` wrote for this repo's tickets are the compatibility corpus: the
// product reads each of them unchanged, through the same reader its commands use.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const EVIDENCE = join(REPO_ROOT, ".trellis/evidence");
const ISSUES = readdirSync(EVIDENCE, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^\d+$/.test(e.name))
  .map((e) => Number(e.name))
  .sort((a, b) => a - b);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp root holding a copy of this repo's bundle of issue 1, changed by `edit`. */
function copyOfBundle(edit: (dir: string, bundle: { runs: Record<string, unknown>[] }) => void) {
  const root = mkdtempSync(join(tmpdir(), "trellis-bundle-"));
  dirs.push(root);
  const dir = join(root, ".trellis/evidence/1");
  cpSync(join(EVIDENCE, "1"), dir, { recursive: true });
  const file = join(dir, "evidence.json");
  const bundle = JSON.parse(readFileSync(file, "utf8")) as { runs: Record<string, unknown>[] };
  edit(dir, bundle);
  writeFileSync(file, JSON.stringify(bundle));
  return root;
}

function rejection(root: string): string {
  try {
    readBundle(root, 1);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected readBundle to refuse the bundle");
}

describe("bundles written by tools/evidence.mjs", () => {
  it("P6: every bundle under .trellis/evidence/ in this repo parses with the core schema", () => {
    const withBundle = ISSUES.filter((issue) =>
      existsSync(join(EVIDENCE, `${String(issue)}/evidence.json`)),
    );
    expect(withBundle.length).toBeGreaterThan(0);
    const parsed = withBundle.map((issue) => readBundle(REPO_ROOT, issue));
    expect(parsed.map((bundle) => bundle?.issue)).toEqual(withBundle);
    for (const bundle of parsed) expect(bundle?.runs.length).toBeGreaterThan(0);
  });

  it("P6: rejects a wrong transcript path, a duplicate id, and a stray file, naming each", () => {
    const wrongPath = copyOfBundle((_, bundle) => {
      bundle.runs[0] = { ...bundle.runs[0], transcript: "P1.txt" };
    });
    expect(rejection(wrongPath)).toContain(
      '.trellis/evidence/1/evidence.json: runs.0.transcript: must be ".trellis/evidence/1/P1.txt"',
    );
    const duplicate = copyOfBundle((_, bundle) => {
      bundle.runs[1] = { ...bundle.runs[1], id: "P1", transcript: ".trellis/evidence/1/P1.txt" };
    });
    expect(rejection(duplicate)).toContain(
      ".trellis/evidence/1/evidence.json: runs.1.id: duplicate P1",
    );
    const stray = copyOfBundle((dir) => {
      writeFileSync(join(dir, "screenshot.png"), "");
    });
    expect(rejection(stray)).toContain(".trellis/evidence/1/screenshot.png: unexpected file");
  });
});
