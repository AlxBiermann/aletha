// `aletha correct transcript`: with consent for one run, screens one private session through the
// loopback model of the trusted policy (transcript-screen.ts) and appends each clear yes once to
// the standard queue, always `unclassified` (docs/architecture/correction-loop.md, "Transcript
// screening"). It prints counts, sources and proposals, never a text, path or error of its input.
import { join } from "node:path";
import { CORRECTIONS_PATH } from "@aletha/core";
import type { TranscriptProposal } from "@aletha/core";
import { traceLine } from "./model-id.ts";
import { CorrectFailure, TRIAGE_GUIDE, publishQueue } from "./queue.ts";
import { fsFailure } from "./screen-access.ts";
import type { ScreenRefusal } from "./screen-access.ts";
import { queueSnapshot } from "./transcript-input.ts";
import { screenTranscript } from "./transcript-screen.ts";
import type { TranscriptFinding, TranscriptScreening } from "./transcript-screen.ts";

const COMMAND = "correct transcript";
const AGAIN = "run again; nothing was recorded, so every new turn is asked again";

export interface TranscriptOptions {
  /** `--opt-in`: consent for this run. */
  readonly optIn?: boolean | undefined;
  /** Every `--session` given. */
  readonly session?: readonly string[] | undefined;
}

function refusal({ refused, fix }: ScreenRefusal, consequence: string): CorrectFailure {
  return new CorrectFailure([`${COMMAND}: ${refused}; ${consequence}`, `fix: ${fix}`]);
}

const unsent = (refused: string, fix: string) => refusal({ refused, fix }, "nothing sent");

/** The queue's text while it is still the file the analysis read; refuses any other. */
function sameQueue({ worktree, queue }: TranscriptScreening): string {
  const now = queueSnapshot(worktree);
  if ("refused" in now) throw refusal(now, "nothing written");
  if (now.queue.identity === queue.identity && now.queue.revision === queue.revision) {
    return now.text;
  }
  const refused = `${CORRECTIONS_PATH} changed during the run`;
  throw refusal({ refused, fix: AGAIN }, "nothing written");
}

/** Appends every finding's row in one write, or none: over the queue as read, never another. */
function publish(screening: TranscriptScreening): void {
  const rows = screening.findings.map(({ row }) => row);
  if (rows.length === 0) return;
  const path = join(screening.worktree, CORRECTIONS_PATH);
  try {
    publishQueue(path, sameQueue(screening), rows, () => void sameQueue(screening));
  } catch (error) {
    if (!fsFailure(error)) throw error;
    // The cause quotes a path, so it stays out.
    const refused = `cannot write ${CORRECTIONS_PATH}`;
    throw refusal({ refused, fix: `make its folder writable, then ${AGAIN}` }, "nothing written");
  }
}

function proposalLine(proposal: TranscriptProposal): string {
  if (proposal.advice === "class") {
    return `proposal ${proposal.class} p=${String(proposal.probability)}, not recorded`;
  }
  return proposal.advice === "none"
    ? "proposal none: no class fits"
    : `proposal none: skipped: ${proposal.reason}`;
}

/** The decision lines of one finding, each naming its turn: a session yields several. */
function traces({ row, decisions }: TranscriptFinding): string[] {
  const turn = row.source.slice(row.source.lastIndexOf(":") + 1);
  return decisions.map((trace) =>
    traceLine({ ...trace, question: `turn ${turn} ${trace.question}` }),
  );
}

function report(screening: TranscriptScreening): void {
  const { findings, known, no, unsure, unavailable } = screening;
  for (const finding of findings) {
    for (const line of traces(finding)) console.error(line);
    console.log(`+ ${finding.row.class} ${finding.row.source}`);
    console.log(`  ${proposalLine(finding.proposal)}`);
  }
  for (const { source, reason } of unavailable) console.log(`skipped ${source}: ${reason}`);
  const added = `${String(findings.length)} entr${findings.length === 1 ? "y" : "ies"}`;
  console.log(
    `${COMMAND}: ${added} added to ${CORRECTIONS_PATH}, ${String(known)} already queued, ${String(no)} no, ${String(unsure)} unsure, ${String(unavailable.length)} unavailable`,
  );
  if (findings.length === 0) return;
  console.log(
    `triage: read each turn in your own session, then give its line a class or dismissed (${TRIAGE_GUIDE})`,
  );
}

async function transcript({ optIn, session = [] }: TranscriptOptions, excess: number) {
  if (excess > 0) {
    const fix = "pass --opt-in and one --session <name.json>, nothing else";
    throw unsent(`${String(excess)} unexpected argument(s)`, fix);
  }
  if (session.length > 1) {
    throw unsent("--session given more than once", "analyse one session per run");
  }
  const [name] = session;
  const { env } = process;
  const screening = await screenTranscript({
    cwd: process.cwd(),
    env,
    consent: optIn,
    session: name,
  });
  if ("refused" in screening) throw refusal(screening, "nothing sent");
  if (screening.accounting === "failed") console.error(`${COMMAND}: usage not staged`);
  publish(screening);
  report(screening);
}

/**
 * `aletha correct transcript --opt-in --session <name.json>`: exit 0 once the analysis is
 * complete and its rows are published, turns without an answer counted as unavailable; exit 1
 * with a fixed text for every refusal, before anything is sent, or, when the queue changed or
 * cannot be written, before anything is written. `excess` is the count of other arguments.
 */
export async function runCorrectTranscript(
  options: TranscriptOptions,
  excess = 0,
): Promise<number> {
  try {
    await transcript(options, excess);
    return 0;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
