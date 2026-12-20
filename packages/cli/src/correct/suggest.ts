// `aletha correct suggest`: the one `correct` action that asks the optional decision model, and
// only for advice (docs/architecture/correction-loop.md, "Class advice").
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { buildCorrectionSuggestion, readCorrectionSuggestion, readNoul } from "@aletha/core";
import type {
  Correction,
  CorrectionSuggestion,
  CorrectionSuggestionRequest,
  DecisionResult,
  Policy,
} from "@aletha/core";
import { invocation } from "../decide/index.ts";
import { LocalError, localFolder, workTreeTop } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { CorrectFailure, queueAt, readQueue } from "./queue.ts";

const COMMAND = "correct suggest";
const NO_FIT = "no class fits";

export interface SuggestOptions {
  readonly note: string;
  readonly file?: string | undefined;
}

/** What one answered batch reports: the model that answered, never the configured alias. */
interface SuggestUsage {
  readonly model: string;
  readonly inputTokens: number;
}

export interface SuggestOutcome {
  readonly exitCode: number;
  /** Answer metadata, not an accounting record: the peer's model text is unscreened. */
  readonly usage: SuggestUsage | undefined;
}

interface Advice {
  /** The one stdout line. */
  readonly line: string;
  /** One record per decision behind a printed class, for stderr. */
  readonly decisions?: readonly string[];
  readonly usage?: SuggestUsage;
}

/** A refusal before anything is sent: no queue text, parser message or policy content in it. */
function refusal(problem: string, fix: string): CorrectFailure {
  return new CorrectFailure([`${COMMAND}: ${problem}; nothing sent`, `fix: ${fix}`]);
}

interface PolicyEntry {
  readonly file: string;
  readonly where: string;
}

/** The policy entry that decides: the work tree's when one is there, else the local folder's. */
function policyEntry(tree: string): PolicyEntry | undefined {
  const inTree = join(tree, DEFAULT_POLICY_PATH);
  if (lstatSync(inTree, { throwIfNoEntry: false }))
    return { file: inTree, where: "work tree root" };
  const local = join(localFolder(tree), DEFAULT_POLICY_PATH);
  if (!lstatSync(local, { throwIfNoEntry: false })) return undefined;
  return { file: local, where: "repository's local folder" };
}

/**
 * The policy `decide doctor` would probe: an entry that is there is read, and an unusable one is
 * refused, never passed over for the next location. `--file` plays no part.
 */
function selectedPolicy(): Policy | undefined {
  let tree: string | undefined;
  let entry: PolicyEntry | undefined;
  try {
    tree = workTreeTop(process.cwd());
    entry = policyEntry(tree);
  } catch (error) {
    if (!(error instanceof LocalError) && !(error instanceof Error && "code" in error)) throw error;
    // Outside a work tree nothing is configured, unless a policy file here says otherwise.
    const here = tree === undefined && error instanceof LocalError;
    if (here && !lstatSync(DEFAULT_POLICY_PATH, { throwIfNoEntry: false })) return undefined;
    throw refusal(
      "cannot locate policy",
      "run inside a Git work tree and use an absolute ALETHA_HOME if set",
    );
  }
  if (entry === undefined) return undefined;
  const result = readPolicyFile(entry.file);
  if ("policy" in result) return result.policy;
  throw refusal(
    "invalid policy",
    `run aletha policy check ${DEFAULT_POLICY_PATH} from the ${entry.where}`,
  );
}

/** The queue `report` would read; a missing one is empty. */
function queueEntries(file: string | undefined): readonly Correction[] {
  const queue = queueAt(file);
  try {
    return readQueue(queue, { command: COMMAND, consequence: "nothing sent" }).entries;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    // The shared reader's detail quotes the JSON parser, which quotes the line it could not read.
    throw refusal(
      `${queue.shown} is unreadable or invalid`,
      "run aletha correct check (with the same --file, if any) and correct each line it names",
    );
  }
}

// The answering ID is a reply's only free text. It is shown only as a plain model ID that repeats
// nothing this command sent: a dot only before version digits, so no host, path or credential.
const MODEL_ID = /^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+|\.[0-9]+)*$/;

function shownModel(model: string, request: CorrectionSuggestionRequest): string {
  const plain = model.length <= 128 && MODEL_ID.test(model);
  return plain && !JSON.stringify(request).includes(model) ? model : "[redacted]";
}

/** One line per answer the printed class rests on: both choices and both companions. */
function decisionRecords(
  request: CorrectionSuggestionRequest,
  result: DecisionResult,
  suggestion: CorrectionSuggestion,
): string[] {
  const model = shownModel(result.model, request);
  return Object.keys(request.questions).map((name) => {
    const answer = result.answers[name];
    const value = answer?.type === "noul" ? readNoul(answer.noul) : suggestion.class;
    return `decision: ${name} = ${value} (model: ${model})`;
  });
}

/** The one batch with both orders, and what its reply allows this command to say. */
async function ask(policy: Policy, request: CorrectionSuggestionRequest): Promise<Advice> {
  const call = invocation({ cwd: process.cwd(), env: process.env });
  const result = await call.decide(policy, process.env, request);
  if (call.accounting() === "failed") console.error(`${COMMAND}: usage not staged`);
  if ("skipped" in result) return { line: `skipped: ${result.skipped}` };
  const suggestion = readCorrectionSuggestion(result);
  const usage = { model: result.model, inputTokens: result.inputTokens };
  // An abstention names no class: every candidate in it is a recommendation this command rejects.
  if (suggestion === null) return { line: NO_FIT, usage };
  if ("skipped" in suggestion) return { line: `skipped: ${suggestion.skipped}` };
  return {
    line: `${suggestion.class} p=${String(suggestion.probability)}`,
    decisions: decisionRecords(request, result, suggestion),
    usage,
  };
}

async function advise({ note, file }: SuggestOptions, excess: number): Promise<Advice> {
  if (excess > 0) {
    throw refusal(
      `${String(excess)} unexpected argument(s)`,
      'quote the note as one argument: --note "<one sentence>"',
    );
  }
  if (!/\S/.test(note)) {
    throw refusal("--note is blank", 'describe the mistake: --note "<one sentence>"');
  }
  const policy = selectedPolicy();
  // Before the queue: without a provider there is nothing to ask, so nothing is read or checked.
  if (policy?.decisionModel === undefined) return { line: "skipped: not configured" };
  const request = buildCorrectionSuggestion(note, queueEntries(file));
  return request === undefined ? { line: NO_FIT } : ask(policy, request);
}

/**
 * `aletha correct suggest --note <sentence> [--file <path>]`: exactly one stdout line and exit 0
 * (`<class> p=<p>`, `no class fits` or `skipped: <reason>`), the decision records of a printed
 * class on stderr; bad input, an unusable policy or queue is refused on stderr with exit 1 before
 * anything is sent. Only private usage staging can write. The note is never printed, so `excess`
 * is the count of arguments besides the options (an unquoted note), never their text.
 */
export async function runCorrectSuggest(
  options: SuggestOptions,
  excess = 0,
): Promise<SuggestOutcome> {
  try {
    const { line, decisions = [], usage } = await advise(options, excess);
    for (const record of decisions) console.error(record);
    console.log(line);
    return { exitCode: 0, usage };
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return { exitCode: 1, usage: undefined };
  }
}
