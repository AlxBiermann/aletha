import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundlePath,
  readBundle,
  runFailure,
  transcriptPath,
  validateBundle,
} from "./evidence-bundle.mjs";

const HASH = "a".repeat(64);

function entry(overrides = {}) {
  return {
    id: "P1",
    claim: "README names AGENTS.md",
    command: "grep -q AGENTS.md README.md",
    expectExit: 0,
    exitCode: 0,
    transcript: transcriptPath(7, "P1"),
    sourceHash: HASH,
    ...overrides,
  };
}

function bundle(overrides = {}, runs = [entry()]) {
  return { schema: 1, issue: 7, runs, ...overrides };
}

describe("evidence bundle validation", () => {
  it("accepts a well-formed bundle", () => {
    expect(validateBundle(bundle(), 7)).toEqual([]);
    const asserted = entry({ id: "P2", transcript: transcriptPath(7, "P2"), expectOutput: "^ok$" });
    expect(validateBundle(bundle({}, [entry(), asserted]), 7)).toEqual([]);
  });

  it.each([
    ["id ../x", entry({ id: "../x", transcript: transcriptPath(7, "../x") }), '"id" "../x"'],
    ["id P1<b>", entry({ id: "P1<b>", transcript: transcriptPath(7, "P1<b>") }), '"id" "P1<b>"'],
    ["a non-canonical transcript", entry({ transcript: "AGENTS.md" }), 'transcript "AGENTS.md"'],
    ["an empty command", entry({ command: "" }), '"command" must be a non-empty string'],
    ["an empty claim", entry({ claim: " " }), '"claim" must be a non-empty string'],
    ["a non-integer exitCode", entry({ exitCode: "0" }), '"exitCode" "0" must be an integer'],
    ["a non-integer expectExit", entry({ expectExit: 0.5 }), '"expectExit" 0.5 must be'],
    ["an expectExit above 255", entry({ expectExit: 256, exitCode: 256 }), '"expectExit" 256'],
    ["a short sourceHash", entry({ sourceHash: "abc" }), '"sourceHash" must be 64 hex'],
    ["a non-hex sourceHash", entry({ sourceHash: "z".repeat(64) }), '"sourceHash" must be 64 hex'],
    ["expectOutput (", entry({ expectOutput: "(" }), '"expectOutput" is not a regular expression'],
  ])("rejects %s", (_, run, message) => {
    const errors = validateBundle(bundle({}, [run]), 7);
    expect(errors).toEqual([expect.stringContaining(message)]);
  });

  it("rejects a duplicate id", () => {
    expect(validateBundle(bundle({}, [entry(), entry()]), 7)).toEqual([
      expect.stringContaining("P1: duplicate id"),
    ]);
  });

  it("rejects schema 2, a wrong issue, and missing or empty runs", () => {
    expect(validateBundle(bundle({ schema: 2 }), 7)).toEqual([
      expect.stringContaining('"schema" is 2, expected 1'),
    ]);
    expect(validateBundle(bundle(), 8)).toEqual(
      expect.arrayContaining([expect.stringContaining('"issue" is 7, expected 8')]),
    );
    expect(validateBundle(bundle({ runs: [] }), 7)).toEqual([
      expect.stringContaining('"runs" must be a non-empty array'),
    ]);
    expect(validateBundle([], 7)).toEqual([expect.stringContaining("must be a JSON object")]);
  });
});

describe("evidence bundle folder", () => {
  let root;

  function writeFolder(files) {
    root = mkdtempSync(join(tmpdir(), "trellis-bundle-"));
    mkdirSync(join(root, ".trellis/evidence/7"), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(root, ".trellis/evidence/7", name), content);
    }
  }

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("reads a valid bundle", () => {
    writeFolder({ "evidence.json": JSON.stringify(bundle()), "P1.txt": "ok\n" });
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
  });

  it("accepts the review record next to the bundle", () => {
    writeFolder({
      "evidence.json": JSON.stringify(bundle()),
      "P1.txt": "ok\n",
      "review.json": "{}",
    });
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
  });

  it("reports a missing bundle as no bundle and no errors", () => {
    root = mkdtempSync(join(tmpdir(), "trellis-bundle-"));
    expect(readBundle(root, 7)).toEqual({ bundle: null, errors: [] });
  });

  it("rejects extra files run.sh and notes.md", () => {
    writeFolder({
      "evidence.json": JSON.stringify(bundle()),
      "P1.txt": "ok\n",
      "run.sh": "rm -rf /\n",
      "notes.md": "x\n",
    });
    const { bundle: read, errors } = readBundle(root, 7);
    expect(read).toBeNull();
    expect(errors).toEqual([
      expect.stringContaining(".trellis/evidence/7/notes.md: unexpected file"),
      expect.stringContaining(".trellis/evidence/7/run.sh: unexpected file"),
    ]);
  });

  it("rejects a transcript without a run and a run without a transcript", () => {
    writeFolder({ "evidence.json": JSON.stringify(bundle()), "P2.txt": "ok\n" });
    expect(readBundle(root, 7).errors).toEqual([
      expect.stringContaining(".trellis/evidence/7/P2.txt: unexpected file"),
      expect.stringContaining("P1: transcript .trellis/evidence/7/P1.txt is missing"),
    ]);
  });

  it("rejects invalid JSON without throwing", () => {
    writeFolder({ "evidence.json": "{", "P1.txt": "ok\n" });
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [expect.stringContaining(`${bundlePath(7)}: invalid JSON`)],
    });
  });
});

describe("evidence bundle run outcome", () => {
  it("passes on the expected exit code without an output assertion", () => {
    expect(runFailure(entry(), "anything")).toBeNull();
    expect(runFailure(entry({ exitCode: 1 }), "")).toBe("exit 1, expected 0");
  });

  it("matches expectOutput per line against the output without ANSI codes", () => {
    const run = entry({ expectOutput: "^Tests +3 passed$" });
    expect(runFailure(run, "x\n\u001b[32mTests  3 passed\u001b[39m\ny\n")).toBeNull();
    expect(runFailure(run, "Tests 2 passed\n")).toBe("output does not match /^Tests +3 passed$/");
  });
});
