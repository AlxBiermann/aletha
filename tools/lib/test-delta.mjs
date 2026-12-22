// `node tools/review.mjs test-delta [--root <dir>]` (#1093): did this change make the tests easier
// to pass? Compares the Vitest files of the merge base with the ones of `HEAD`, the committed diff
// a reviewer gets, and lists deleted test files, removed cases and cases with fewer direct
// assertions, each at its old place.
//
// Advice: findings and a clean comparison both exit 0, because a test may go for a good reason
// (G-5 asks for that reason, the reviewer judges it). What cannot be compared (no merge base, a
// blob that is no text, a syntax error) throws, so it is never reported as clean. Files are read as
// git blobs and parsed (test-delta-cases.mjs), never run. Titles are printed, code is not.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { displayName } from "../gate/checks/protected-paths.mjs";
import { BASE_REF } from "./bundle.mjs";
import { isBinary } from "./change-key.mjs";
import { ROOT, run } from "./sh.mjs";
import { readTestFile } from "./test-delta-cases.mjs";

const TEST_FILE = /\.test\.(ts|mjs)$/;
const REGULAR = new Set(["100644", "100755"]);
const LIMITS =
  "limits: counts direct expect and assert calls per case. Not seen: a weaker assertion in place of a strong one; assertions inside helpers; skips and retries (no-flake-workarounds reports those); tables that are no array literal in the same file; whether vitest.config.ts still includes a moved file.";

function git(root, args) {
  const result = run("git", args, { cwd: root });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

/** The test files `HEAD` changes: `[{ path, before, after }]`, a side null when it has none. */
function changedTests(root) {
  const base = git(root, ["merge-base", BASE_REF, "HEAD"]).trim();
  const raw = git(root, ["diff", "--raw", "--no-abbrev", "--no-renames", "-z", base, "HEAD"]);
  const fields = raw.split("\0");
  const files = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const path = fields[i + 1];
    if (!TEST_FILE.test(path)) continue;
    const [oldMode, newMode, oldOid, newOid] = fields[i].slice(1).split(" ");
    files.push({
      path,
      before: REGULAR.has(oldMode) ? oldOid : null,
      // A symlink is not followed: whatever it names, the file that held the cases is gone.
      after: REGULAR.has(newMode) ? newOid : null,
    });
  }
  return files;
}

function readSide(root, { path }, oid, side) {
  const text = git(root, ["cat-file", "blob", oid]);
  try {
    if (isBinary(text)) throw new Error("not UTF-8 text");
    return { path, oid, ...readTestFile(path, text) };
  } catch (error) {
    throw new Error(`${displayName(path)} (${side}): ${error.message}`, { cause: error });
  }
}

const place = ({ path, suites, title }) => JSON.stringify([path, suites, title]);

/** Takes the pairs with the same `keyOf` out of `lost` and `fresh`, one for one, in order. */
function takePairs(lost, fresh, keyOf) {
  const waiting = Map.groupBy(fresh, keyOf);
  const pairs = [];
  const rest = [];
  for (const before of lost) {
    const after = waiting.get(keyOf(before))?.shift();
    if (after === undefined) rest.push(before);
    else pairs.push({ before, after });
  }
  return { pairs, lost: rest, fresh: [...waiting.values()].flat() };
}

/**
 * Pairs the old cases with the new ones: by place first (unchanged ones before edited ones), then what moved unchanged (same title and
 * code, then same code under a new title), last a title that is left exactly once on both sides,
 * which is a guess (`guessed`) and reported as one. What is left of the old cases is removed. Pure.
 */
function matchCases(before, after) {
  const same = takePairs(before, after, (item) => `${place(item)}\0${item.code}`);
  const byPlace = takePairs(same.lost, same.fresh, place);
  const moved = takePairs(byPlace.lost, byPlace.fresh, ({ title, code }) => `${title}\0${code}`);
  const renamed = takePairs(moved.lost, moved.fresh, ({ code }) => code);
  const once = (cases) => {
    const byTitle = Map.groupBy(cases, ({ title }) => title);
    return cases.filter(({ title }) => title !== null && byTitle.get(title).length === 1);
  };
  const single = takePairs(once(renamed.lost), once(renamed.fresh), ({ title }) => title);
  const guessed = single.pairs;
  const found = new Set(guessed.map((pair) => pair.before));
  return {
    pairs: [...same.pairs, ...byPlace.pairs, ...moved.pairs, ...renamed.pairs, ...guessed],
    guessed,
    removed: renamed.lost.filter((item) => !found.has(item)),
  };
}

/** A case for a reader: its old place and title; control characters escaped, a computed title named. */
function nameOf({ path, line, suites, title }) {
  const names = [...suites, title].map((name) => name ?? "(computed title)");
  return `${displayName(path)}:${line} ${JSON.stringify(names.join(" > "))}`;
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * One line per deleted file, with how many of its cases are nowhere else. A file whose cases all
 * live on elsewhere, or whose whole content does, moved and is not listed. Pure.
 */
function deletedFiles(sides, removed) {
  const added = new Set(sides.filter(({ after }) => after !== null).map(({ after }) => after.oid));
  return sides.flatMap(({ path, before, after }) => {
    if (before === null || after !== null || added.has(before.oid)) return [];
    const gone = removed.filter((item) => item.path === path).length;
    const total = before.cases.length;
    if (total > 0 && gone === 0) return [];
    return [
      `deleted test file ${displayName(path)}:1: ${gone} of ${count(total, "case")} not found elsewhere`,
    ];
  });
}

/** A case or suite that runs for fewer rows of its table than before, or for unknown ones. Pure. */
function tableNotes({ before, after }) {
  if (before.rows === null || (after.rows ?? 0) >= before.rows) return [];
  const now = after.rows ?? "not readable";
  return [`${nameOf(before)}: its table had ${count(before.rows, "row")}, now ${now}`];
}

/** What makes the comparison of one pair of cases uncertain. Pure. */
function pairNotes({ before, after }) {
  const moved = before.inPlace && !after.inPlace;
  const notes = moved ? [`${nameOf(before)}: its function is no longer written in place`] : [];
  return [...notes, ...tableNotes({ before, after })];
}

/** What the comparison cannot decide, one line each. Pure. */
function notesOf(sides, { pairs, guessed }) {
  const notes = guessed.map(
    ({ before, after }) =>
      `${nameOf(before)}: matched by title only with ${displayName(after.path)}:${after.line}; its code changed`,
  );
  const tables = (key) => sides.flatMap((side) => side[key]?.tables ?? []);
  const suites = takePairs(tables("before"), tables("after"), place).pairs;
  notes.push(...suites.flatMap(tableNotes), ...pairs.flatMap(pairNotes));
  const [old, now] = ["before", "after"].map((key) =>
    sides.reduce((sum, side) => sum + (side[key]?.outside ?? 0), 0),
  );
  if (now < old) {
    notes.push(`assertions outside any case (helpers, hooks): ${old} before, ${now} now`);
  }
  const unread = sides.filter(({ before }) => before?.cases.length === 0);
  return [...notes, ...unread.map(({ path }) => `${displayName(path)}: no case recognised`)];
}

/** The report on `sides` (`{ path, before, after }`, `readTestFile` results or null). Pure. */
function report(sides) {
  const casesOf = (key) => sides.flatMap((side) => side[key]?.cases ?? []);
  const match = matchCases(casesOf("before"), casesOf("after"));
  const deleted = new Set(sides.filter(({ after }) => after === null).map(({ path }) => path));
  const signals = [
    ...deletedFiles(sides, match.removed),
    // The cases of a deleted file are in its line.
    ...match.removed
      .filter(({ path }) => !deleted.has(path))
      .map((item) => `removed case ${nameOf(item)}: ${count(item.assertions, "direct assertion")}`),
    ...match.pairs
      .filter(({ before, after }) => after.assertions < before.assertions)
      .map(
        ({ before, after }) =>
          `lost assertions ${nameOf(before)}: ${before.assertions} before, ${after.assertions} now at ${displayName(after.path)}:${after.line}`,
      ),
  ];
  const files = count(sides.length, "changed test file");
  const head =
    signals.length === 0
      ? `test-delta: no deleted test file, removed case or lost assertion (${files})`
      : `test-delta: ${count(signals.length, "signal")} for the reviewer (${files}); find the replacement or the reason for each`;
  const notes = notesOf(sides, match).map((note) => `note: ${note}`);
  return [head, ...signals.map((signal) => `- ${signal}`), ...notes, LIMITS].join("\n");
}

/** `review.mjs test-delta` with the arguments after it; throws when nothing can be compared. */
export function testDeltaCommand(argv) {
  let root;
  try {
    root = parseArgs({ args: argv, options: { root: { type: "string" } } }).values.root ?? ROOT;
  } catch (error) {
    if (!String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
    console.error("usage: node tools/review.mjs test-delta [--root <dir>]");
    return 1;
  }
  const dir = resolve(root);
  const sides = changedTests(dir).map((file) => ({
    path: file.path,
    before: file.before && readSide(dir, file, file.before, "merge base"),
    after: file.after && readSide(dir, file, file.after, "HEAD"),
  }));
  console.log(report(sides));
  return 0;
}
