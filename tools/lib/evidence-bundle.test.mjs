import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundlePath,
  criteriaPath,
  readBundle,
  readCriteria,
  readSummary,
  runFailure,
  summaryPath,
  textHash,
  transcriptPath,
  validateBundle,
  validateCriteria,
} from "./evidence-bundle.mjs";

const STRAY =
  "a bundle folder holds only evidence.json, review.json, criteria.json, summary.md and the P<n>.txt transcripts of its runs";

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

  it("accepts a lowercase sha256 changeHash, and a run without one (product-written)", () => {
    expect(validateBundle(bundle({}, [entry({ changeHash: "b".repeat(64) })]), 7)).toEqual([]);
    expect(validateBundle(bundle({}, [entry({ changeHash: undefined })]), 7)).toEqual([]);
  });

  it.each([
    ["short", "abc"],
    ["uppercase", "B".repeat(64)],
    ["not hex", "z".repeat(64)],
    ["a number", 1],
    ["null", null],
  ])("rejects a changeHash that is %s", (_, changeHash) => {
    expect(validateBundle(bundle({}, [entry({ changeHash })]), 7)).toEqual([
      '.trellis/evidence/7/evidence.json: P1: "changeHash" must be 64 lowercase hex characters',
    ]);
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

  // Mirrors the summary.md case of parseEvidenceBundle in packages/core/src/evidence.test.ts.
  it("accepts summary.md, still rejects another unknown file, and reads the summary", () => {
    const files = { "evidence.json": JSON.stringify(bundle()), "P1.txt": "ok\n" };
    writeFolder({ ...files, "summary.md": "## Summary\n" });
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
    expect(readSummary(root, 7)).toEqual({ text: "## Summary\n", errors: [] });
    writeFileSync(join(root, ".trellis/evidence/7/notes.md"), "x\n");
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [`.trellis/evidence/7/notes.md: unexpected file; ${STRAY}`],
    });
  });

  it("rejects a summary.md that is a directory, and reads a missing summary as none", () => {
    writeFolder({ "evidence.json": JSON.stringify(bundle()), "P1.txt": "ok\n" });
    expect(readSummary(root, 7)).toEqual({ text: null, errors: [] });
    mkdirSync(join(root, summaryPath(7)));
    expect(readBundle(root, 7).errors).toEqual([
      `.trellis/evidence/7/summary.md: unexpected entry; ${STRAY}`,
    ]);
    expect(readSummary(root, 7)).toEqual({
      text: null,
      errors: [`${summaryPath(7)}: must be a regular file`],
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

describe("criteria record", () => {
  let root;
  const text = "- [ ] **P1** one\n- [ ] **P2** two";
  const record = (overrides = {}) => ({
    schema: 1,
    issue: 7,
    hash: textHash(text),
    criteria: text,
    frozenAt: "2026-11-18",
    changes: [],
    ...overrides,
  });

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function writeCriteria(content) {
    root = mkdtempSync(join(tmpdir(), "trellis-criteria-"));
    mkdirSync(join(root, ".trellis/evidence/7"), { recursive: true });
    writeFileSync(join(root, criteriaPath(7)), content);
  }

  it("accepts a frozen record with a change and allows it in the bundle folder", () => {
    const changed = record({ changes: [{ at: "2026-11-19", hash: "b".repeat(64), reason: "r" }] });
    expect(validateCriteria(changed, 7)).toEqual([]);
    writeCriteria(JSON.stringify(changed));
    expect(readCriteria(root, 7)).toEqual({ criteria: changed, errors: [] });
    writeFileSync(join(root, bundlePath(7)), JSON.stringify(bundle()));
    writeFileSync(join(root, transcriptPath(7, "P1")), "ok\n");
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
  });

  it("rejects a hash that is not the sha256 of the criteria text", () => {
    expect(validateCriteria(record({ hash: "0".repeat(64) }), 7)).toEqual([
      `${criteriaPath(7)}: "hash" is not the sha256 of "criteria"; the frozen record was edited`,
    ]);
    expect(validateCriteria(record({ criteria: `${text}\n- [ ] **P3** three` }), 7)).toEqual([
      expect.stringContaining('"hash" is not the sha256 of "criteria"'),
    ]);
  });

  it("rejects another issue, a bad schema and a bad date", () => {
    expect(validateCriteria(record({ issue: 8, schema: 2, frozenAt: "today" }), 7)).toEqual([
      `${criteriaPath(7)}: "schema" is 2, expected 1`,
      `${criteriaPath(7)}: "issue" is 8, expected 7`,
      `${criteriaPath(7)}: "frozenAt" "today" must be a YYYY-MM-DD date`,
    ]);
  });

  it("rejects a change without a reason, date or hash", () => {
    const changes = [{ at: "2026-11-19", hash: "b".repeat(64), reason: " " }, { reason: "r" }];
    expect(validateCriteria(record({ changes }), 7)).toEqual([
      `${criteriaPath(7)}: changes[0]: "reason" must be a non-empty string`,
      `${criteriaPath(7)}: changes[1]: "at" undefined must be a YYYY-MM-DD date`,
      `${criteriaPath(7)}: changes[1]: "hash" must be 64 lowercase hex characters`,
    ]);
    expect(validateCriteria(record({ changes: {} }), 7)).toEqual([
      `${criteriaPath(7)}: "changes" must be an array`,
    ]);
    expect(validateCriteria(record({ changes: ["r"] }), 7)).toEqual([
      `${criteriaPath(7)}: changes[0] must be an object`,
    ]);
  });

  it("rejects a record that is not an object and a missing or empty criteria text", () => {
    for (const value of [null, [], "x"]) {
      expect(validateCriteria(value, 7)).toEqual([`${criteriaPath(7)}: must be a JSON object`]);
    }
    for (const criteria of [undefined, "", " ", 3]) {
      expect(validateCriteria(record({ criteria }), 7)).toEqual([
        `${criteriaPath(7)}: "criteria" must be the non-empty normalised criteria text`,
      ]);
    }
  });

  it("reads a missing file as none, and invalid JSON or a non-file as errors", () => {
    root = mkdtempSync(join(tmpdir(), "trellis-criteria-"));
    expect(readCriteria(root, 7)).toEqual({ criteria: null, errors: [] });
    rmSync(root, { recursive: true, force: true });
    writeCriteria("{");
    expect(readCriteria(root, 7)).toEqual({
      criteria: null,
      errors: [expect.stringContaining(`${criteriaPath(7)}: invalid JSON`)],
    });
    rmSync(join(root, criteriaPath(7)));
    mkdirSync(join(root, criteriaPath(7)));
    expect(readCriteria(root, 7)).toEqual({
      criteria: null,
      errors: [`${criteriaPath(7)}: must be a regular file`],
    });
  });
});
