// `aletha correct table`: the enforcement table of `AGENTS.md` and the queue entries of its rules
// without an enforcer (docs/architecture/correction-loop.md, "The enforcement table"). It reads
// the files of one folder as data and runs nothing of it.
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import {
  GATE_CONFIG_PATH,
  RuleTableError,
  STOP_HOOK_HARNESSES,
  planRuleTable,
  stopHookPath,
  wiredHooks,
  workflowJobs,
} from "@aletha/core";
import type { EnforcerFacts, RuleTablePlan } from "@aletha/core";
import { lookupPath } from "./propose-paths.ts";
import {
  CorrectFailure,
  localToday,
  queueAt,
  queueIn,
  readQueue,
  replaceText,
  repoRoot,
} from "./queue.ts";
import type { Queue } from "./queue.ts";

const COMMAND = "correct table";
const AGENTS = "AGENTS.md";
const WORKFLOWS = ".github/workflows";
const READER = { command: COMMAND, consequence: "nothing written" };

export interface TableOptions {
  readonly write?: true | undefined;
  readonly check?: true | undefined;
  readonly root?: string | undefined;
  readonly file?: string | undefined;
}

/** The text of the file at `path` as strict UTF-8, so writing it back keeps its bytes. */
function textOf(path: string, shown: string): string {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isFile() !== true) {
    throw new CorrectFailure([
      `${COMMAND}: ${shown} is ${entry === undefined ? "missing" : "no regular file"}`,
      `fix: the table is kept only in a regular ${shown} that holds the lines <!-- aletha:rules --> and <!-- /aletha:rules -->`,
    ]);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new CorrectFailure([`${COMMAND}: ${shown} is not valid UTF-8`, "fix: save it as UTF-8"]);
  }
}

/** The row ids of the gate config below `root`, read as data; none without one. */
function gateIds(root: string): string[] {
  const path = join(root, GATE_CONFIG_PATH);
  if (!existsSync(path)) return [];
  try {
    const config = JSON.parse(readFileSync(path, "utf8")) as { checks?: { id?: unknown }[] };
    return (config.checks ?? []).flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    throw new CorrectFailure([
      `${COMMAND}: ${GATE_CONFIG_PATH} is no gate config, so no rule can be checked against it`,
      "fix: correct it as `aletha gate run` says",
    ]);
  }
}

function jobIds(root: string): string[] {
  const folder = join(root, WORKFLOWS);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .flatMap(({ name }) => workflowJobs(readFileSync(join(folder, name), "utf8")));
}

/** Whether the repo-relative `path` is a file below `root`. */
function isFile(root: string, path: string): boolean {
  const normal = posix.normalize(path);
  if (posix.isAbsolute(normal) || normal.startsWith("..") || normal.includes("\0")) return false;
  return lookupPath(join(root, normal), statSync)?.isFile() === true;
}

function enforcerFacts(root: string): EnforcerFacts {
  const hooks = STOP_HOOK_HARNESSES.flatMap((harness) => {
    const path = stopHookPath(harness);
    if (!isFile(root, path)) return [];
    return wiredHooks(readFileSync(join(root, path), "utf8"), path.endsWith(".json"));
  });
  return {
    gateIds: new Set(gateIds(root)),
    jobs: new Set(jobIds(root)),
    hooks: new Set(hooks),
    isFile: (path) => isFile(root, path),
  };
}

/** The folder worked on and its queue: `--root`, else the repository's root and the state root's queue. */
function placeOf({ root, file }: TableOptions): { readonly root: string; readonly queue: Queue } {
  if (root !== undefined) {
    const dir = resolve(root);
    return { root: dir, queue: file === undefined ? queueIn(dir) : queueAt(file) };
  }
  const repo = repoRoot(COMMAND, "run it in one, or pass --root <dir>");
  return { root: repo, queue: queueAt(file, repo) };
}

function plan(options: TableOptions) {
  const place = placeOf(options);
  const text = textOf(join(place.root, AGENTS), AGENTS);
  const read = readQueue(place.queue, READER);
  const input = { file: AGENTS, text, queue: read, today: localToday() };
  try {
    const planned = planRuleTable({ ...input, facts: enforcerFacts(place.root) });
    return { ...place, text, queueText: read.text, planned };
  } catch (error) {
    if (!(error instanceof RuleTableError)) throw error;
    throw new CorrectFailure(error.issues.map((issue) => `${COMMAND}: ${AGENTS} ${issue}`));
  }
}

/** Writes `text` over the file at `path` that still holds `before`; a failed write is a refusal. */
function replace(path: string, shown: string, before: string, text: string): void {
  if (text === before) return;
  try {
    replaceText(path, text, () => {
      const now = existsSync(path) ? readFileSync(path, "utf8") : "";
      if (now === before) return;
      throw new CorrectFailure([
        `${COMMAND}: ${shown} changed while this command ran; it was not written`,
        "fix: run the command again",
      ]);
    });
  } catch (error) {
    if (error instanceof CorrectFailure) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new CorrectFailure([`${COMMAND}: cannot write ${shown}: ${reason}`]);
  }
}

const resultLine = ({ rules, marked }: RuleTablePlan): string =>
  `rule table ok: ${String(rules)} rule(s) in ${AGENTS}, ${String(marked.length)} without an enforcer, each in the queue`;

function table(options: TableOptions): void {
  if ((options.write === true) === (options.check === true)) {
    throw new CorrectFailure([
      `${COMMAND}: pass --write to bring the table up to date, or --check to judge it`,
    ]);
  }
  const { root, queue, text, queueText, planned } = plan(options);
  if (options.check === true) {
    if (planned.stale.length > 0) {
      throw new CorrectFailure([
        ...planned.stale.map((line) => `${AGENTS}: ${line}`),
        `fix: aletha ${COMMAND} --write`,
      ]);
    }
  } else {
    // The queue first: a run that stops in between leaves a rule queued, never one that is only marked.
    replace(queue.path, queue.shown, queueText, planned.queueText);
    replace(join(root, AGENTS), AGENTS, text, planned.text);
    for (const rule of planned.marked) console.log(`no enforcer: ${rule}`);
  }
  console.log(resultLine(planned));
}

/** `aletha correct table --write|--check`: exit 0 with the result line, else 1 with every reason. */
export function runCorrectTable(options: TableOptions): number {
  try {
    table(options);
    return 0;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
