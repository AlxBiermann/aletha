// How `aletha ratchet packets` prints a packet: a line for a reader, or a task file for an agent
// (`parseTaskFile`, `lintTaskBody`). docs/architecture/ratchet.md, "Work packets".
import { isTestFile } from "./ratchet-packets.ts";
import type { WorkPacket } from "./ratchet-packets.ts";

/** What a task tells its agent beside the packet itself. */
export interface PacketContext {
  /** The command line that lowers the baseline once violations are gone. */
  readonly lower: string;
  /** The Aletha CLI in the repository, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The ref the packet's change is measured from. */
  readonly base: string;
}

const count = (n: number, noun: string): string => `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
/** `text` on one line, every run of control characters and line breaks as one blank. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

/** `text` as Markdown code, in a longer fence when it holds backticks itself. */
function code(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map(([run]) => run.length);
  if (runs.length === 0) return `\`${oneLine(text)}\``;
  const fence = "`".repeat(Math.max(...runs) + 1);
  return `${fence} ${oneLine(text)} ${fence}`;
}

const shellWord = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** `path` as a Scope glob: a character the grammar refuses stands as `?`, which matches it. */
const scopeGlob = (path: string): string => path.replace(/[\s{}[\]!`*]/gu, "?");

const folderOf = ({ files: [first = ""] }: WorkPacket): string =>
  first.includes("/") ? first.slice(0, first.lastIndexOf("/")) : "the root folder";

/** The packet as text: a heading, its files, its rules with their fix, and its tests. */
export function packetText({ id, files, violations, rules, tests, changes }: WorkPacket): string {
  const busy = changes === null ? "" : `, ${count(changes, "change")}`;
  return [
    `${id}: ${count(violations, "violation")} in ${count(files.length, "file")}${busy}`,
    ...files.map((file) => `  ${oneLine(file)}`),
    ...rules.map(
      ({ rule, count: n, fix }) =>
        `  ${oneLine(rule)}: ${String(n)}${fix === null ? "" : `. Fix: ${oneLine(fix)}`}`,
    ),
    ...(tests.length === 0 ? [] : [`  tests: ${tests.map(oneLine).join(", ")}`]),
  ].join("\n");
}

/** Exits 0 only when no key of the baseline is one of `files`. */
function goneCommand(files: readonly string[]): string {
  const keys = files.map((file) => `-e ${shellWord(`${JSON.stringify(file)}: {`)}`);
  return `test -f .aletha/baseline.json && ! grep -qF ${keys.join(" ")} .aletha/baseline.json`;
}

/**
 * The criterion on the tests: those found by name, or that the agent has to look for them. A test
 * the packet itself changes cannot stay unedited, so its cases have to.
 */
function testCriterion({ files, tests }: WorkPacket, base: string): string {
  const own = files.filter(isTestFile);
  const others = tests.filter((test) => !files.includes(test));
  const cases = `The cases of ${own.map(code).join(", ")} are the same after the change, none removed, skipped or weakened, and pass`;
  if (own.length > 0 && others.length === 0) return cases;
  const unedited = uneditedCriterion(others, base);
  return own.length === 0 ? unedited : `${cases}. ${unedited}`;
}

function uneditedCriterion(tests: readonly string[], base: string): string {
  if (tests.length === 0) {
    return "No test was found by name: the tests that cover these files, or new ones written before the change, pass before and after it";
  }
  const paths = tests.map(shellWord).join(" ");
  return `The files' tests pass unedited, and ${code(`git diff --exit-code ${base} -- ${paths}`)} exits 0`;
}

/**
 * The packet as a task file: a title, then goal, proof criteria, scope, blockers and playbook, in
 * the grammar `aletha task new` and `lintTaskBody` accept, whatever the paths and rule texts hold.
 */
export function packetTask(packet: WorkPacket, { lower, cli, base }: PacketContext): string {
  const { id, files, violations, rules } = packet;
  return [
    `# Baseline ${id}: remove ${count(violations, "violation")} in ${oneLine(folderOf(packet))}`,
    "",
    "## Goal",
    "",
    `Bring ${count(files.length, "file")} of \`.aletha/baseline.json\` to zero violations without changing what the code does. Fix each finding at its cause; never suppress a rule or raise the baseline.`,
    "",
    ...rules.map(
      ({ rule, count: n, fix }) =>
        `- ${code(rule)}: ${String(n)}${fix === null ? "" : `. Fix: ${oneLine(fix)}`}`,
    ),
    "",
    `Then lower the baseline: ${code(lower)}`,
    "",
    "## Proof criteria",
    "",
    `- [ ] **P1** ${testCriterion(packet, base)}.`,
    `- [ ] **P2** The baseline has no entry for the files: ${code(goneCommand(files))} exits 0.`,
    `- [ ] **P3** The gate is green: ${code(`${cli} gate run --phase static`)} exits 0.`,
    "",
    "## Scope",
    "",
    ...[...new Set(files.map(scopeGlob))].map((glob) => `- \`${glob}\``),
    "- `.aletha/baseline.json` shared: only lower counts",
    "",
    "## Blocked by",
    "",
    "none",
    "",
    "## Playbook",
    "",
    "chore",
    "",
  ].join("\n");
}
