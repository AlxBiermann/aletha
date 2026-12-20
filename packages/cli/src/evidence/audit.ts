// `aletha evidence audit` (#1110): advice about a ticket's committed proof runs, never a verdict.
// The questions are #1109's preparation, the answers read by #1108; the command's advisor is
// #1133's bound invocation of #228's `decide`, injected by program.ts so that nothing here, and
// nothing the gate imports from this module, reaches decision code (docs/architecture/evidence.md,
// "Evidence audit"; docs/architecture/usage.md, "Explicit CLI callers").
import { readEvidenceSupport, readNoul } from "@aletha/core";
import type {
  DecisionResult,
  EvidenceAuditRequest,
  EvidenceAuditScore,
  EvidenceAuditSkip,
  Policy,
} from "@aletha/core";
import { Command } from "commander";
import { prepareTrustedEvidenceAudit } from "./audit-source.ts";
import type { EvidenceAuditSkipped } from "./audit-source.ts";

/** #228's `decide` as program.ts injects it; its transport is its own. */
export type EvidenceAdvisor = (
  policy: Policy,
  env: NodeJS.ProcessEnv,
  request: EvidenceAuditRequest,
) => Promise<DecisionResult | { readonly skipped: string }>;

/** What became of an invocation's dispatches, as #1133's `accounting()` reports it. */
type EvidenceAccounting = "idle" | "staged" | "unattached" | "failed";

/**
 * #1133's `invocation` as program.ts injects it: one per audit, created once the snapshot is
 * prepared, for the issue that snapshot is of. Each dispatch of its `decide` is staged for that
 * ticket when it is the one checked out, else left unattached; `usage record` imports it.
 */
export type EvidenceInvocation = (context: {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly ticket: number;
}) => { readonly decide: EvidenceAdvisor; readonly accounting: () => EvidenceAccounting };

export interface EvidenceAuditInput {
  /** Where to look for the repository. */
  readonly cwd: string;
  /** The caller's environment: CI, gate, proof run, git, and a hosted provider's access. */
  readonly env: NodeJS.ProcessEnv;
  /** The ticket as typed; without it the issue of the branch `HEAD` names. */
  readonly issue?: string | undefined;
  /** The caller's consent, for this call only, that a hosted provider receives the transcripts. */
  readonly authorizeHosted?: boolean | undefined;
}

/** One answered call, an abstention included: the proof it was about and what the reply reported. */
export interface EvidenceAuditCall {
  readonly id: string;
  /** The answering model, not the configured name; the peer's text, unscreened. */
  readonly model: string;
  readonly inputTokens: number;
}

/** The scores of one committed snapshot. */
export interface EvidenceAuditReport {
  readonly issue: number;
  /** The commit every input was read from. */
  readonly commit: string;
  /** sha256 over the record's and transcripts' bytes (#1109): what the scores are about. */
  readonly digest: string;
  /** One per proof run in numeric id order; a probability is the model's own, unrounded. */
  readonly results: readonly (EvidenceAuditScore | EvidenceAuditSkip)[];
  readonly calls: readonly EvidenceAuditCall[];
}

/** `decide`'s skips before any request leaves that hold for every proof alike. */
const UNSENT: readonly string[] = ["not configured", "no access", "invalid policy"];

// The answering ID is a reply's only free text. It is shown only as a plain model ID that repeats
// nothing the request held: a dot only before version digits, so no host, path or credential.
const MODEL_ID = /^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+|\.[0-9]+)*$/;

function shownModel(model: string, request: EvidenceAuditRequest): string {
  const plain = model.length <= 128 && MODEL_ID.test(model);
  return plain && !JSON.stringify(request).includes(model) ? model : "[redacted]";
}

interface Audit {
  readonly report: EvidenceAuditReport;
  /** One diagnostic line per score: the decision behind it and the model that answered. */
  readonly trace: readonly string[];
}

/** The advisor of one audit of the prepared `ticket`, from the caller's `cwd` and `env`. */
type AdvisorOf = (ticket: number) => EvidenceAdvisor;

async function audit(
  input: EvidenceAuditInput,
  advisorOf: AdvisorOf,
): Promise<Audit | EvidenceAuditSkipped> {
  const { cwd, env, issue, authorizeHosted } = input;
  const trusted = prepareTrustedEvidenceAudit({
    cwd,
    env,
    ...(issue === undefined ? {} : { issue }),
    authorizeHosted: authorizeHosted === true,
  });
  if ("skipped" in trusted) return trusted;
  const { preparation, policy } = trusted;
  // Bound to the issue the snapshot was prepared for, never to a question, a reply or the provider.
  const advise = advisorOf(preparation.issue);
  // Proof ids are `P<n>` (`parseEvidenceBundle`): P2 before P10.
  const questions = [...preparation.questions].sort(
    (a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)),
  );
  const results: (EvidenceAuditScore | EvidenceAuditSkip)[] = [];
  const calls: EvidenceAuditCall[] = [];
  const trace: string[] = [];
  // One at a time: each call has `decide`'s own deadline, so the whole audit is bounded too.
  for (const question of questions) {
    if (!("request" in question)) {
      results.push(question);
      continue;
    }
    const { id, request } = question;
    const answer = await advise(policy, env, request);
    if ("skipped" in answer && UNSENT.includes(answer.skipped)) return { skipped: answer.skipped };
    const result = readEvidenceSupport(id, answer);
    results.push(result);
    if ("skipped" in answer) continue;
    calls.push({ id, model: answer.model, inputTokens: answer.inputTokens });
    if ("support" in result) {
      const decision = readNoul(result.probability);
      trace.push(
        `decision: ${id} demonstrated = ${decision} (model: ${shownModel(answer.model, request)})`,
      );
    }
  }
  const { commit, digest } = preparation;
  return { report: { issue: preparation.issue, commit, digest, results, calls }, trace };
}

/**
 * Asks the policy's decision model, once per committed proof run of the ticket in numeric id
 * order, whether its transcript demonstrates its claim; or says why nothing was asked. Every
 * input is the one snapshot `prepareEvidenceAudit` released; nothing is run, read again,
 * written or decided. A skip before any request (no snapshot, no opt-in, no consent, no access,
 * the gate, a proof run, CI) is one `{ skipped }`; a failed call skips only its own proof.
 */
export async function auditEvidence(
  input: EvidenceAuditInput,
  advise: EvidenceAdvisor,
): Promise<EvidenceAuditReport | EvidenceAuditSkipped> {
  const result = await audit(input, () => advise);
  return "skipped" in result ? result : result.report;
}

/** The stdout line of a proof; classified on the full probability, shown to two places. */
function lineOf(result: EvidenceAuditScore | EvidenceAuditSkip): string {
  if ("skipped" in result) return `${result.id} skipped: ${result.skipped}`;
  return `${result.id} ${result.support} p=${result.probability.toFixed(2)}`;
}

/**
 * `aletha evidence audit [<issue>] [--allow-hosted-transcripts]`: one stdout line per proof run,
 * or one `skipped: <reason>`; the decision behind each score on stderr, and one fixed stderr line
 * when a dispatch could not be staged. Exit 0 whatever the advice or its accounting: it changes no
 * record, check or verdict. A skip before the snapshot is prepared creates no invocation.
 */
async function runEvidenceAudit(
  input: EvidenceAuditInput,
  invoke: EvidenceInvocation,
): Promise<number> {
  let accounting: (() => EvidenceAccounting) | undefined;
  const result = await audit(input, (ticket) => {
    const call = invoke({ cwd: input.cwd, env: input.env, ticket });
    accounting = call.accounting;
    return call.decide;
  });
  if ("skipped" in result) {
    console.log(`skipped: ${result.skipped}`);
    return 0;
  }
  for (const line of result.trace) console.error(line);
  if (accounting?.() === "failed") console.error("evidence audit: usage not staged");
  for (const proof of result.report.results) console.log(lineOf(proof));
  return 0;
}

const HELP = `
Advice only: a score never passes or fails a proof, changes no evidence or tracked file and
exits 0.

Asks only when the policy committed at the base names a decisionModel, never in a proof run, the
gate, CI or local task storage. Every input is read from the commit HEAD names: the committed
record and transcripts, never the work tree. One request per proof run holds three data fields:
the claim, the command and an excerpt of the control-stripped transcript (whole when short, else
the lines the expected output matched and the last lines). A hosted provider (typesafe) receives
them only with --allow-hosted-transcripts on this call; a loopback local provider needs no flag.

Before anything is sent, the record, the transcripts and every request are scanned for known
token shapes, and one finding sends nothing. A clean scan is no proof that a transcript holds no
secret: read what you send. Run a trusted, installed aletha, not a branch's own build: the
branch's code decides what this command scans and sends.

Each request sent is staged under .aletha/.cache/ for the audited ticket when its branch is
checked out: a random call ID, the time, the provider, and the answering model and token counts,
or "unknown" when the reply reported none; aletha usage record imports it. Another issue's
branch, an ordinary branch or a detached HEAD gets the same advice, counted for no ticket.

Output: "<P-id> supported|unsure|not shown p=<p>" or "<P-id> skipped: <reason>" per proof, or
one "skipped: <reason>" when nothing is asked.`;

/** The `audit` subcommand of `evidence`, over the invocation program.ts injects. */
export function auditCommand(invoke: EvidenceInvocation): Command {
  return new Command("audit")
    .description(
      "ask the policy's decision model whether each committed proof transcript demonstrates its claim; advice only",
    )
    .argument("[issue]", "the ticket; default: the issue of the checked-out ticket branch")
    .option(
      "--allow-hosted-transcripts",
      "consent, for this call only, that a hosted provider receives the claims, commands and transcript excerpts",
    )
    .addHelpText("after", HELP)
    .action(async (issue: string | undefined, options: { allowHostedTranscripts?: boolean }) => {
      process.exitCode = await runEvidenceAudit(
        {
          cwd: process.cwd(),
          env: process.env,
          issue,
          authorizeHosted: options.allowHostedTranscripts === true,
        },
        invoke,
      );
    });
}
