// Driver of features/correct-table.md: `aletha correct table`. Contract: ../SKILL.md.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BIN, DriveFailure, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

// The driver writes its few files itself; it reads nothing under `fixtures/`.
export const fixtures = [];

const AGENTS = "AGENTS.md";
const QUEUE = ".aletha/corrections.jsonl";
const HEAD = "# Working here\n\nOur own words.\n\n";
const TAIL = "\n## Rules\n\n- Ask before you delete data.\n- Lint runs in `gate:lint`.\n";
const START = "<!-- aletha:rules -->\n";
const END = "<!-- /aletha:rules -->\n";
const TABLE = ["correct", "table", "--root", "."];
const FIX = "fix: aletha correct table --write\n";
const entry = (over) =>
  `${JSON.stringify({
    date: "2026-12-01",
    class: "swallowed-error",
    source: "https://example.invalid/pull/1",
    note: "Handle or rethrow every error.",
    rule: "gate:lint",
    ...over,
  })}\n`;
const gate = (...ids) => {
  const table = { id: "rule-table", use: "aletha/rule-table", group: "guardrails" };
  return JSON.stringify({ schema: 1, checks: [...ids.map((id) => ({ id, run: "true" })), table] });
};

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const read = (dir, path) => readFileSync(join(dir, path), "utf8");

function same(label, actual, expected) {
  if (actual !== expected)
    throw new DriveFailure(`${label}: got\n${actual}\nexpected\n${expected}`);
  console.log(`${label}: ok\n`);
}

const openEntries = (dir) =>
  read(dir, QUEUE)
    .split("\n")
    .filter((line) => line.includes('"rule-without-enforcer"') && line.endsWith('"rule":null}'))
    .length;

const ok = (rules, marked) =>
  `rule table ok: ${rules} rule(s) in AGENTS.md, ${marked} without an enforcer, each in the queue\n`;

/** Red, written, green: the class gets its row, the loose bullet its queue entry, the rest stays. */
function driveWrite(dir) {
  expectRun({
    label: "--check is red for a class without its row and a rule that names no enforcer",
    args: [...TABLE, "--check"],
    cwd: dir,
    exit: 1,
    includes: [
      "AGENTS.md: the table lacks the row: Handle or rethrow every error. <!-- class: swallowed-error --> | `gate:lint`\n",
      'AGENTS.md: a rule without an enforcer is not in the queue: "AGENTS.md: Ask before you delete data."\n',
      FIX,
    ],
  });
  expectExact({
    label: "--write brings both files up to date",
    args: [...TABLE, "--write"],
    cwd: dir,
    exit: 0,
    out: `no enforcer: Ask before you delete data.\n${ok(1, 1)}`,
  });
  const text = read(dir, AGENTS);
  console.log(text);
  same(
    "the text before and after the block",
    text.replace(/(?<=aletha:rules -->\n)[^]*(?=<!-- \/)/, ""),
    HEAD + START + END + TAIL,
  );
  same("one open queue entry", String(openEntries(dir)), "1");
  const queue = read(dir, QUEUE);
  expectExact({
    label: "--check is green",
    args: [...TABLE, "--check"],
    cwd: dir,
    exit: 0,
    out: ok(1, 1),
  });
  expectRun({ label: "a second --write", args: [...TABLE, "--write"], cwd: dir, exit: 0 });
  same("changes neither file", read(dir, AGENTS) + read(dir, QUEUE), text + queue);
}

/** A row a person added, then its enforcer, then the enforcer gone: marked, closed, open again. */
function driveEnforcer(dir) {
  const row = "| No raw SQL | `gate:sql` |\n";
  write(dir, { [AGENTS]: read(dir, AGENTS).replace(/\n(?=\n<!-- \/aletha)/, `\n${row}`) });
  expectRun({
    label: "a row whose enforcer does not exist",
    args: [...TABLE, "--write"],
    cwd: dir,
    exit: 0,
    includes: ["no enforcer: No raw SQL\n"],
  });
  same(
    "is marked",
    String(/\| No raw SQL +\| \*\*none\*\* `gate:sql` +\|/.test(read(dir, AGENTS))),
    "true",
  );
  same("and queued", String(openEntries(dir)), "2");
  write(dir, { ".aletha/gate.json": gate("lint", "sql") });
  expectRun({
    label: "once the check exists, --write unmarks it and closes the entry",
    args: [...TABLE, "--write"],
    cwd: dir,
    exit: 0,
    includes: [ok(2, 1)],
  });
  same(
    "its queue entry",
    String(/"source":"AGENTS\.md: No raw SQL".*"rule":"gate:sql"\}/.test(read(dir, QUEUE))),
    "true",
  );
  write(dir, { ".aletha/gate.json": gate("lint") });
  const label = "the gate's built-in check is red when the enforcer is gone";
  expectRun({
    label,
    args: ["gate", "run", "--only", "rule-table"],
    cwd: dir,
    exit: 1,
    includes: ["✖ rule-table\n", "**none** `gate:sql`", FIX, "gate: RED (rule-table)\n"],
  });
}

function driveBroken(dir) {
  const texts = {
    "without the block": HEAD,
    "with a doubled block": HEAD + START + END + START + END,
    "with a nested block": HEAD + START + START + END + END,
    "with text in the block": `${HEAD + START}Some words.\n${END}`,
  };
  for (const [name, text] of Object.entries(texts)) {
    write(dir, { [AGENTS]: text });
    const queue = read(dir, QUEUE);
    expectRun({
      label: `--write refuses an AGENTS.md ${name}`,
      args: [...TABLE, "--write"],
      cwd: dir,
      exit: 1,
      includes: ["correct table: AGENTS.md "],
    });
    same("nothing was written", read(dir, AGENTS) + read(dir, QUEUE), text + queue);
  }
}

export default function drive() {
  const dir = makeTempDir();
  write(dir, {
    [AGENTS]: HEAD + START + END + TAIL,
    [QUEUE]: entry({}),
    ".aletha/gate.json": gate("lint"),
  });
  console.log(`CLI: ${BIN.slice(BIN.indexOf("packages/"))}\n`);
  driveWrite(dir);
  driveEnforcer(dir);
  driveBroken(dir);
}
