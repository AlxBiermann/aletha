import { CORRECTION_SNAPSHOT_PATH, DEFAULT_API_URL, PROPOSALS_DIR } from "@aletha/core";
import { Command, Option } from "commander";
import { runCorrectCheck } from "./check.ts";
import { runCollect, runCorrect } from "./correct.ts";
import type { AddOptions, CollectOptions } from "./correct.ts";
import { runCorrectFetch } from "./fetch.ts";
import type { CorrectFetchOptions } from "./fetch.ts";
import { runContextCapture } from "./fetch-context.ts";
import { DEFAULT_TIMEOUT, runPropose } from "./propose.ts";
import type { ProposeOptions } from "./propose.ts";
import { runCorrectSuggest } from "./suggest.ts";
import type { SuggestOptions } from "./suggest.ts";
import { SESSION_CHOICES, runCorrectSession } from "./session.ts";
import type { SessionOptions } from "./session.ts";
import { runCorrectTable } from "./table.ts";
import type { TableOptions } from "./table.ts";
import { SESSION_FOLDER } from "./transcript-file.ts";
import { runCorrectTranscript } from "./transcript.ts";
import type { TranscriptOptions } from "./transcript.ts";

// L-4: the read-only preparation of one private session (#1149), which sends nothing; its analysis
// (#1150), which `correct transcript` publishes; the offline replay (#1152), which no command runs.
export { prepareTranscriptInput } from "./transcript-input.ts";
export { replayTranscripts } from "./transcript-replay.ts";
export type { TranscriptReplay, TranscriptReplayOptions } from "./transcript-replay.ts";
export { screenTranscript } from "./transcript-screen.ts";
export type { TranscriptFinding, TranscriptScreening } from "./transcript-screen.ts";
export type {
  LocalPolicy,
  TranscriptInput,
  TranscriptInputOptions,
  TranscriptInputRefusal,
  TranscriptQueue,
} from "./transcript-input.ts";

const FILE_HELP =
  "queue file (default: .aletha/corrections.jsonl under the state root: the git repository root, or the local folder in local mode)";
const SINCE_HELP =
  "YYYY-MM-DD; commits with this committer date or later, GitHub signals with this UTC date or later";
const GITHUB_HELP = `snapshot of \`aletha correct fetch\` (it writes ${CORRECTION_SNAPSHOT_PATH} by default; a --with-review-context capture is read as metadata only); agent PRs are those on the policy's branchPrefix`;
const SCREENING_HELP = `
Screening by the decision model of .aletha/policy.json is not calibrated yet, so collect asks no
model: every signal is queued and no untagged comment is. A run that could reach the model says
so on stderr.

Once bands are calibrated on approved evidence, a run asks only when the policy committed on
origin/main names a decisionModel you can reach, protects itself and matches main's and the work
tree's; never in CI, the gate, a proof run or local task mode. It would then send, per commit, the
text of added comment lines without a tag and, per agent pull request, the text and diff hunk of
each new human review thread start, the latter only from a snapshot of correct fetch
--with-review-context: a hosted provider receives that text, a local one keeps it on loopback. A
clear yes queues the untagged line; a clear no leaves the review start out and prints an
"omitted" line with its source and probability. That is the model's omission, not a human's
dismissal: nothing is recorded, and a later run may queue it. Reverts, tagged comments, review
findings, change requests and closed pull requests never depend on an answer.`;
const CONTEXT_HELP = `
--with-review-context is an explicit, private capture. Only when .aletha/policy.json committed on
origin/main names a decisionModel you can reach (aletha decide doctor), protects itself and
matches main's and the work tree's, and only for the policy's own repository through
https://api.github.com; never in CI, the gate, a proof run or local task mode. It also asks
GitHub, for each review thread a human started on an agent pull request, its first comment's
text and the diff hunk it is attached to, and writes them with
the snapshot (schema 2) into the new file --out names: it must not exist yet, be under
.aletha/.cache/corrections/ (not github.json), be git-ignored and untracked. The file is
owner-only; the default snapshot is left untouched. collect --github reads it as metadata only.
Passing it to a collection that asks the decision model can disclose that text and those hunks
to the configured provider. Remove it once screened: rm <file>.`;

const TRANSCRIPT_HELP = `
Nothing runs this by itself: both options are needed each time, for exactly one session.

--session names a file in ${SESSION_FOLDER}/ by its basename. It is a
normalized session (docs/architecture/correction-loop.md, "Normalized session input"), never a
harness's own log: untracked, git-ignored, yours and chmod 600. No folder is listed or searched.

Asked only when .aletha/policy.json committed on origin/main names a local decisionModel on a
loopback address, protects itself and matches main's and the work tree's; never a hosted one, and
never in CI, the gate, a proof run or local task mode. Trusting what answers on that port is up
to you. Per human turn that is not queued yet, one request holds that turn's text and the agent
text right before it. After a clear yes a second one holds the human text and the queue's classes
with their notes.

Each clear yes becomes one unclassified line of .aletha/corrections.jsonl, which you may commit:
the turn's date, transcript:<harness>:<session>:turn:<n> and a fixed note, no text. A proposed
class is printed, not recorded; read the turn yourself and classify or dismiss the line. Each
request is staged under .aletha/.cache/ for the checked-out ticket (model and token counts only)
until aletha usage record imports it.

The session file stays until you remove it: rm ${SESSION_FOLDER}/<name>.json`;

/**
 * `aletha correct add|check|collect|report|table|propose|suggest [--file <path>]`, `aletha correct
 * transcript --opt-in --session <name.json>`, `aletha correct session …` and `aletha correct fetch [--repo <owner/name>]
 * --since <date> [--out <file>] [--api-url <url>]`.
 */
export function correctCommand(): Command {
  const correct = new Command("correct").description(
    "the correction queue .aletha/corrections.jsonl: record mistakes, collect them, screen a session, find classes, ask for class advice; fetch GitHub review signals",
  );
  correct
    .command("add")
    .description("append one entry with today's date and rule null")
    .requiredOption(
      "--class <class>",
      "kebab-case class of the mistake, unclassified, or dismissed",
    )
    .requiredOption("--source <source>", "PR, issue, or commit URL")
    .requiredOption("--note <note>", "one sentence")
    .option("--file <path>", FILE_HELP)
    .action((options: AddOptions) => {
      process.exitCode = runCorrect("add", options);
    });
  correct.addCommand(checkCommand());
  correct
    .command("collect")
    .description(
      "queue revert commits, added workaround comments, and the blocker and major findings of added review records on main since a date as unclassified; with --github also closed agent PRs, human change requests and human review-thread starts of a correct fetch snapshot; skips known sources",
    )
    .requiredOption("--since <date>", SINCE_HELP)
    .option("--github <file>", GITHUB_HELP)
    .option("--file <path>", FILE_HELP)
    .addHelpText("after", SCREENING_HELP)
    .action(async (options: CollectOptions) => {
      process.exitCode = await runCollect(options);
    });
  correct
    .command("report")
    .description(
      "print `<class> <count>` for each class with 2+ distinct occurrences and no rule, then the unclassified count",
    )
    .option("--file <path>", FILE_HELP)
    .action((options: { file?: string }) => {
      process.exitCode = runCorrect("report", options);
    });
  correct.addCommand(tableCommand());
  correct.addCommand(proposeCommand());
  correct.addCommand(suggestCommand());
  correct.addCommand(sessionCommand());
  correct.addCommand(transcriptCommand());
  correct.addCommand(fetchCommand());
  return correct;
}

/**
 * `aletha correct fetch [--repo <owner/name>] --since <date> [--out <file>] [--api-url <url>]
 * [--with-review-context]`; registering it reads no policy and checks no access.
 */
function fetchCommand(): Command {
  return new Command("fetch")
    .description(
      "write a snapshot of pull requests with their reviews and review threads (links and metadata, no text, no logins) from the GitHub API (token: GITHUB_TOKEN or GH_TOKEN); the only correct command that calls GitHub (only `correct suggest` and `correct transcript` ask the decision model)",
    )
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote's)")
    .requiredOption("--since <YYYY-MM-DD>", "first UTC day: pull requests updated from then on")
    .option(
      "--out <file>",
      `snapshot file (default: ${CORRECTION_SNAPSHOT_PATH} at the repository root)`,
    )
    .option(
      "--api-url <url>",
      "REST API base URL (GitHub Enterprise Server: https://<host>/api/v3)",
      DEFAULT_API_URL,
    )
    .option(
      "--with-review-context",
      "also capture the text and diff hunk of human review thread starts on agent PRs into a new private --out file (see below)",
    )
    .addHelpText("after", CONTEXT_HELP)
    .action(async (options: CorrectFetchOptions & { withReviewContext?: true }) => {
      process.exitCode = await (options.withReviewContext === true
        ? runContextCapture(options)
        : runCorrectFetch(options));
    });
}

/**
 * `aletha correct suggest --note <sentence> [--file <path>]`: asks the decision model, and only
 * when run; registering it reads no policy and opens no connection.
 */
function suggestCommand(): Command {
  return (
    new Command("suggest")
      .description(
        "print advice on the class of a new mistake, only when .aletha/policy.json (the work tree's, else the local folder's) names a decisionModel: one line and exit 0, `<class> p=<probability>` when the model picks the same queued class in both orders, `no class fits`, or `skipped: <reason>` (not configured, no access, a failed request); on stderr one `decision:` line per answer a printed class rests on. A hosted provider receives the note and the shortlisted class names with their notes, nothing else; a local provider keeps them on loopback. Leaves the queue and evidence unchanged. On a ticket branch, privately stages usage per request for `usage record`; `correct add` still takes the --class you choose",
      )
      .requiredOption(
        "--note <note>",
        "one sentence about the new mistake, quoted as one argument; sent, never printed",
      )
      .option("--file <path>", `${FILE_HELP}; it selects the queue only, never the policy`)
      // Commander's own refusal would print the words of an unquoted note.
      .allowExcessArguments()
      .action(async (options: SuggestOptions, command: Command) => {
        process.exitCode = (await runCorrectSuggest(options, command.args.length)).exitCode;
      })
  );
}

const SESSION_HELP = `
Nothing runs this by itself: --opt-in is needed each time, for exactly one session, which must have
run in this work tree. No other session is opened or listed, nothing is sent, and it refuses in CI,
the gate and a proof run.

Kept are the turns you typed and, before each, the agent's last message; not its thinking, tool
calls, their results, or what the harness itself put into your messages. A turn over the limit is
cut with a mark, and a long session keeps its last turns; stderr says so. What looks like a token or
private key is replaced, and so is each match of --redact. That is no guarantee: read the file
before you use it.

The file goes into ${SESSION_FOLDER}/, yours alone (chmod 600), git-ignored,
under a new random session id, never over a file. Remove it when you are done with it.`;

const collected = (value: string, before: readonly string[] | undefined) => [
  ...(before ?? []),
  value,
];

/** `aletha correct session …`: registering it or asking for its help looks for no session. */
function sessionCommand(): Command {
  return (
    new Command("session")
      .description(
        "with your consent for this run, write one of your Claude Code, omp or Codex sessions of this work tree as the private, normalized session that correct transcript reads",
      )
      .requiredOption("--opt-in", "consent to read this one session, for this run only")
      .addOption(
        new Option(
          "--harness <name>",
          "the harness the session ran in; cursor says why it is not read",
        )
          .choices(SESSION_CHOICES)
          .makeOptionMandatory(),
      )
      .requiredOption(
        "--session <file or id>",
        "the session's id, or the path of its file",
        collected,
      )
      .option("--redact <regex>", "replace each match too; may be given more than once", collected)
      .requiredOption("--out <name.json>", `the new file's basename in ${SESSION_FOLDER}/`)
      .addHelpText("after", SESSION_HELP)
      // Commander's own refusals would print what was typed.
      .allowUnknownOption()
      .allowExcessArguments()
      .action((options: SessionOptions, command: Command) => {
        process.exitCode = runCorrectSession(options, command.args.length);
      })
  );
}

/**
 * `aletha correct transcript --opt-in --session <name.json>`: registering it or asking for its
 * help reads no policy, looks for no session and opens no connection.
 */
function transcriptCommand(): Command {
  return (
    new Command("transcript")
      .description(
        "with your consent for this run, ask the local decision model whether you corrected the agent in one private, normalized session, and queue each clear yes as unclassified; everything stays on this machine",
      )
      .requiredOption("--opt-in", "consent to read and analyse this one session, for this run only")
      .requiredOption(
        "--session <name.json>",
        `the session file's basename in ${SESSION_FOLDER}/ (see below)`,
        (name: string, before: readonly string[] | undefined) => [...(before ?? []), name],
      )
      .addHelpText("after", TRANSCRIPT_HELP)
      // Commander's own refusals would print what was typed.
      .allowUnknownOption()
      .allowExcessArguments()
      .action(async (options: TranscriptOptions, command: Command) => {
        process.exitCode = await runCorrectTranscript(options, command.args.length);
      })
  );
}

/** `aletha correct check [--file <path>]`: the gate's queue rules as one command; never writes. */
function checkCommand(): Command {
  return new Command("check")
    .description(
      "validate the queue with the rules and messages of the gate check corrections: one `<file>:<line>: <problem>` line per problem and exit 1, or `corrections ok: <n> line(s)`; a missing queue is red; writes nothing",
    )
    .option(
      "--file <path>",
      "queue file (default: .aletha/corrections.jsonl under the state root: the git repository root, or the local folder in local mode; outside a repository the working directory)",
    )
    .action((options: { file?: string }) => {
      process.exitCode = runCorrectCheck(options);
    });
}

/** `aletha correct table --write|--check [--root <dir>] [--file <path>]`. */
function tableCommand(): Command {
  return new Command("table")
    .description(
      "keep the enforcement table of AGENTS.md, the block between the lines <!-- aletha:rules --> and <!-- /aletha:rules -->: one row per queued class with a rule, a rule without an enforcer that exists marked **none** and queued once",
    )
    .option("--write", "bring the block and the queue up to date; nothing else of the file changes")
    .option("--check", "write nothing; exit 1 when --write would change something")
    .option("--root <dir>", "the folder holding AGENTS.md (default: the git repository root)")
    .option("--file <path>", `${FILE_HELP}; with --root the one below that folder`)
    .action((options: TableOptions) => {
      process.exitCode = runCorrectTable(options);
    });
}

/**
 * `aletha correct propose <file> [--file <queue>] [--timeout <seconds>] [--transcripts <dir>]
 * [--no-run]`.
 */
function proposeCommand(): Command {
  return new Command("propose")
    .description(
      `validate a class proposal (${PROPOSALS_DIR}/<class>.json) against the queue and history, then run its check in temporary copies: it must exit non-zero at the cited commit (check files overlaid) and 0 on the working tree`,
    )
    .argument("<file>", "proposal file, relative to the working directory")
    .option("--file <path>", FILE_HELP)
    .option(
      "--timeout <seconds>",
      "seconds setup and the check may each run; then their process group is killed",
      DEFAULT_TIMEOUT,
    )
    .option(
      "--transcripts <dir>",
      "write each side's full output to <dir>/fails-at.txt and <dir>/working-tree.txt",
    )
    .option("--no-run", "validate only; copy and run nothing")
    .action(async (file: string, options: ProposeOptions) => {
      process.exitCode = await runPropose(file, options);
    });
}
