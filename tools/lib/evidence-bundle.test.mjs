import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundleDir,
  bundlePath,
  criteriaPath,
  readBundle,
  readCriteria,
  readSummary,
  roundsPath,
  runFailure,
  summaryPath,
  textHash,
  transcriptPath,
  validateBundle,
  validateCriteria,
} from "./evidence-bundle.mjs";

// The same cases drive `packages/cli/src/evidence/bundle-cases.test.ts`, so Stage 0 and the
// product agree; `fixtures/evidence/cases/README.md` says how a case is named and read.
const CASES = join(resolve(import.meta.dirname, "../.."), "fixtures/evidence/cases");
/** `<key.path>--<defect>[--core-only]`: the key path or folder entry the readers must name. */
const CASE_NAME = /^(.+?)--[a-z0-9-]+?(--core-only)?$/;
/** Key paths Stage 0 does not read: only there may the product alone reject a case. */
const CORE_ONLY_KEY = /^(?:bundle|runs\.\d+|runs\.\d+\.artifacts(?:\.\d+(?:\.\w+)?)?)$/;
/** The issue a case is read as when its own `issue` is no positive integer. */
const DEFAULT_ISSUE = 7;
/** This reader's name in the README's `## Skipped` entries. */
const READER = "Stage 0";
const SKIPPED_ENTRY = /^- `((?:valid|invalid)\/[^`]+)` wrong in (Stage 0|the product) /gm;

/** The README's `## Skipped` entries, each `{ path, reader }` with the reader in the wrong. */
function skippedCases() {
  const readme = readFileSync(join(CASES, "README.md"), "utf8");
  const section = readme.split(/^## /m).find((part) => part.startsWith("Skipped\n")) ?? "";
  return [...section.matchAll(SKIPPED_ENTRY)].map(([, path, reader]) => ({ path, reader }));
}

/** Cases this reader gets wrong until their ticket fixes it; the other reader still runs them. */
const WRONG_HERE = skippedCases()
  .filter(({ reader }) => reader === READER)
  .map(({ path }) => path);

function caseNames(kind) {
  return readdirSync(join(CASES, kind), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !WRONG_HERE.includes(`${kind}/${e.name}`))
    .map((e) => e.name)
    .sort();
}

const INVALID = caseNames("invalid");

const IN_FOLDER = /^\.aletha\/evidence\/\d+\/([^:/]+): unexpected /;
const MISSING_TRANSCRIPT = /: transcript \S+\/(P\d+\.txt) is missing$/;
const IN_BUNDLE = /^\.aletha\/evidence\/\d+\/evidence\.json: (.*)$/;
const WHOLE_RUN = /^runs\[(\d+)\] must be an object$/;
const RUN = /^(?:runs\[(\d+)\]|(P\d+)): (?:"(\w+)"|(transcript) |duplicate (id))/;

/** `runs.<i>[.<key>]` of a run's error; a `P<n>` label is the last run with that id (a duplicate's). */
function runKeyPath(message, runs) {
  const whole = WHOLE_RUN.exec(message);
  if (whole !== null) return `runs.${whole[1]}`;
  const match = RUN.exec(message);
  if (match === null) throw new Error(`unexpected Stage 0 error: ${message}`);
  const [, index, id, quoted, transcript, duplicate] = match;
  const i = index ?? String(runs.findLastIndex((run) => run?.id === id));
  return `runs.${i}.${quoted ?? transcript ?? duplicate}`;
}

/** The key path (`bundle` for the whole document) or folder entry a Stage 0 error names. */
function keyPathOf(error, runs) {
  const entry = IN_FOLDER.exec(error) ?? MISSING_TRANSCRIPT.exec(error);
  if (entry !== null) return entry[1];
  const message = IN_BUNDLE.exec(error)?.[1] ?? error;
  if (message === "must be a JSON object") return "bundle";
  return /^"(\w+)"/.exec(message)?.[1] ?? runKeyPath(message, runs);
}

describe("evidence cases", () => {
  const roots = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** Copies a case to `.aletha/evidence/<issue>/` of a temp root, where `readBundle` reads it. */
  function loadCase(kind, name) {
    const dir = join(CASES, kind, name);
    const json = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8"));
    const issue = Number.isSafeInteger(json?.issue) && json.issue > 0 ? json.issue : DEFAULT_ISSUE;
    const root = mkdtempSync(join(tmpdir(), "aletha-bundle-case-"));
    roots.push(root);
    cpSync(dir, join(root, bundleDir(issue)), { recursive: true });
    return { root, issue, json };
  }

  it.each(caseNames("valid"))("accepts valid/%s unchanged", (name) => {
    const { root, issue, json } = loadCase("valid", name);
    expect(readBundle(root, issue)).toEqual({ bundle: json, errors: [] });
  });

  it.each(INVALID.filter((name) => !name.endsWith("--core-only")))(
    "rejects invalid/%s and names its key path",
    (name) => {
      const keyPath = CASE_NAME.exec(name)?.[1];
      expect(keyPath, `${name} must be named <key.path>--<defect>`).toBeDefined();
      const { root, issue, json } = loadCase("invalid", name);
      const { bundle, errors } = readBundle(root, issue);
      expect(bundle).toBeNull();
      expect([...new Set(errors.map((error) => keyPathOf(error, json.runs)))]).toEqual([keyPath]);
    },
  );

  // The deliberate difference: Stage 0 ignores a key it does not know; the product rejects it.
  it.each(INVALID.filter((name) => name.endsWith("--core-only")))(
    "accepts invalid/%s, which only the product rejects",
    (name) => {
      const keyPath = CASE_NAME.exec(name)?.[1] ?? "";
      expect(CORE_ONLY_KEY.test(keyPath), `${name}: Stage 0 reads ${keyPath}`).toBe(true);
      const { root, issue, json } = loadCase("invalid", name);
      expect(readBundle(root, issue)).toEqual({ bundle: json, errors: [] });
    },
  );

  // An entry stays listed only while Stage 0 still gets its case wrong: the fix must remove it.
  it.each(WRONG_HERE)("still gets %s wrong until its ticket fixes Stage 0", (path) => {
    const [kind, name] = path.split("/");
    const { root, issue } = loadCase(kind, name);
    expect(readBundle(root, issue).errors.length === 0).toBe(kind === "invalid");
  });
});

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
  // A case is read as the bundle of its own issue; the issue of the branch is the caller's.
  it("rejects the bundle of another issue", () => {
    expect(validateBundle(bundle(), 8)).toEqual(
      expect.arrayContaining([expect.stringContaining('"issue" is 7, expected 8')]),
    );
  });
});

describe("evidence bundle folder", () => {
  let root;

  function writeFolder(files) {
    root = mkdtempSync(join(tmpdir(), "aletha-bundle-"));
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(root, ".aletha/evidence/7", name), content);
    }
  }

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("reports a missing bundle as no bundle and no errors", () => {
    root = mkdtempSync(join(tmpdir(), "aletha-bundle-"));
    expect(readBundle(root, 7)).toEqual({ bundle: null, errors: [] });
  });

  it("rejects invalid JSON without throwing", () => {
    writeFolder({ "evidence.json": "{", "P1.txt": "ok\n" });
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [expect.stringContaining(`${bundlePath(7)}: invalid JSON`)],
    });
  });

  it("reads the summary, a missing one as none and a directory as an error", () => {
    writeFolder({ "evidence.json": JSON.stringify(bundle()), "P1.txt": "ok\n" });
    expect(readSummary(root, 7)).toEqual({ text: null, errors: [] });
    writeFileSync(join(root, summaryPath(7)), "## Summary\n");
    expect(readSummary(root, 7)).toEqual({ text: "## Summary\n", errors: [] });
    rmSync(join(root, summaryPath(7)));
    mkdirSync(join(root, summaryPath(7)));
    expect(readSummary(root, 7)).toEqual({
      text: null,
      errors: [`${summaryPath(7)}: must be a regular file`],
    });
  });

  it("admits usage.jsonl and rounds.jsonl without parsing them but refuses a stray file", () => {
    const usage = '{"schema":1}\n';
    writeFolder({
      "evidence.json": JSON.stringify(bundle()),
      "P1.txt": "ok\n",
      "usage.jsonl": usage,
    });
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
    expect(roundsPath(7)).toBe(".aletha/evidence/7/rounds.jsonl");
    writeFileSync(join(root, roundsPath(7)), "not JSON\n");
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
    writeFileSync(join(root, bundleDir(7), "notes.md"), "stray\n");
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [
        `${bundleDir(7)}notes.md: unexpected file; a bundle folder holds only evidence.json, review.json, criteria.json, summary.md, usage.jsonl, rounds.jsonl and the P<n>.txt transcripts of its runs`,
      ],
    });
  });

  it("refuses a directory or link named rounds.jsonl", () => {
    writeFolder({ "evidence.json": JSON.stringify(bundle()), "P1.txt": "ok\n" });
    const path = join(root, roundsPath(7));
    const rejected = {
      bundle: null,
      errors: [expect.stringContaining(`${roundsPath(7)}: unexpected entry;`)],
    };
    mkdirSync(path);
    expect(readBundle(root, 7)).toEqual(rejected);
    rmSync(path, { recursive: true });
    symlinkSync("P1.txt", path);
    expect(readBundle(root, 7)).toEqual(rejected);
  });
});

describe("unkeyed roots", () => {
  const EVIDENCE = ".aletha/evidence/ holds only the ticket folders <N>/, each a directory";
  const RECEIPTS =
    ".delos/receipts/ holds only the Delos receipts <N>.json and <N>.bundle.json, each a regular file";
  let root;

  /** A temp repo with `files` (repo-relative path to content) and `links` (path to target). */
  function tree(files, links = {}) {
    root = mkdtempSync(join(tmpdir(), "aletha-unkeyed-"));
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    for (const [path, target] of Object.entries(links)) symlinkSync(target, join(root, path));
  }

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("unkeyed root: accepts ticket folders and the receipt pairs Delos writes", () => {
    tree({
      [bundlePath(7)]: JSON.stringify(bundle()),
      [transcriptPath(7, "P1")]: "ok\n",
      ".aletha/evidence/12/summary.md": "## Summary\n",
      ".delos/receipts/1.json": "{}\n",
      ".delos/receipts/1.bundle.json": "{}\n",
    });
    expect(readBundle(root, 7)).toEqual({ bundle: bundle(), errors: [] });
  });

  it("unkeyed root: refuses every stray entry by name before the bundle's own errors", () => {
    tree(
      {
        [bundlePath(7)]: JSON.stringify(bundle()),
        ".aletha/evidence/.DS_Store": "",
        ".aletha/evidence/media/a.png": "png",
        ".aletha/evidence/it's.md": "x",
        ".delos/receipts/1.json/x": "{}\n",
        ".delos/receipts/evil.mjs": "export default 1;\n",
      },
      { ".aletha/evidence/08": "7", ".delos/receipts/2.json": "1.json" },
    );
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [
        `.aletha/evidence/.DS_Store: unexpected file; ${EVIDENCE}. Fix: remove it: rm .aletha/evidence/.DS_Store`,
        `.aletha/evidence/08: unexpected entry; ${EVIDENCE}. Fix: remove it: rm .aletha/evidence/08`,
        `.aletha/evidence/it's.md: unexpected file; ${EVIDENCE}. Fix: remove it: rm '.aletha/evidence/it'\\''s.md'`,
        `.aletha/evidence/media: unexpected directory; ${EVIDENCE}. Fix: remove it: rm -r .aletha/evidence/media`,
        `.delos/receipts/1.json: unexpected directory; ${RECEIPTS}. Fix: remove it: rm -r .delos/receipts/1.json`,
        `.delos/receipts/2.json: unexpected entry; ${RECEIPTS}. Fix: remove it: rm .delos/receipts/2.json`,
        `.delos/receipts/evil.mjs: unexpected file; ${RECEIPTS}. Fix: remove it: rm .delos/receipts/evil.mjs`,
        `${bundlePath(7)}: P1: transcript ${transcriptPath(7, "P1")} is missing`,
      ],
    });
  });

  it("unkeyed root: refuses a stray and a root that is no directory without a bundle", () => {
    tree(
      { ".aletha/evidence/notes.md": "x", "elsewhere/1.json": "{}\n", ".delos/.keep": "" },
      {
        ".delos/receipts": "../elsewhere",
      },
    );
    expect(readBundle(root, 7)).toEqual({
      bundle: null,
      errors: [
        `.aletha/evidence/notes.md: unexpected file; ${EVIDENCE}. Fix: remove it: rm .aletha/evidence/notes.md`,
        `.delos/receipts: no directory; ${RECEIPTS}. Fix: remove it: rm .delos/receipts`,
      ],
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
    root = mkdtempSync(join(tmpdir(), "aletha-criteria-"));
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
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
    root = mkdtempSync(join(tmpdir(), "aletha-criteria-"));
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
