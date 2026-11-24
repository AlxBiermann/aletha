import { stripVTControlCharacters } from "node:util";
import {
  evidenceBundlePath,
  evidenceTranscriptPath,
  isProofId,
  renderEvidenceSummary,
  runFailure,
  staleReason,
  upsertRun,
} from "@trellis/core";
import type { EvidenceBundle, EvidenceRun } from "@trellis/core";
import { Command } from "commander";
import { UsageError, parseRunArgs } from "./args.ts";
import { registerArtifacts } from "./artifacts.ts";
import { removePage, writePage } from "./page.ts";
import { readBundle, readTranscript, writeBundle, writeTranscript } from "./bundle.ts";
import { executeProof } from "./proof.ts";
import { branchChangeKey, mergeBase } from "./change-key.ts";
import { EvidenceFailure, shortHead, sourceHash, ticketBranch } from "./repo.ts";

const USAGE = `usage:
  trellis evidence run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>
  trellis evidence rerun [--check]
  trellis evidence summary
  trellis evidence artifacts <P-id>
  trellis evidence page`;

/** The refusal off a ticket branch; `pattern` is `<branchPrefix><N>-…`. */
function noBranch(pattern: string): string {
  return `not on a ticket branch (${pattern}); start the ticket first: node tools/ticket.mjs start <N>`;
}

/** Output lines of a failing run shown after its report line. */
const TAIL_LINES = 40;

/** The issue of the current branch and the repo root, or an `EvidenceFailure` off a ticket branch. */
function ticketRepo(): { issue: number; root: string } {
  const { issue, root, pattern } = ticketBranch(process.cwd(), process.env);
  if (issue === null) throw new EvidenceFailure(noBranch(pattern));
  return { issue, root };
}

function loadRuns(root: string, issue: number): EvidenceBundle["runs"] {
  const bundle = readBundle(root, issue);
  if (bundle === null) {
    throw new EvidenceFailure(
      `no evidence in ${evidenceBundlePath(issue)}; capture it: trellis evidence run P1 "<claim>" -- <command>`,
    );
  }
  return bundle.runs;
}

/** Prints the result line of a run (and the tail of its output when it failed); true if it passed. */
function report(run: EvidenceRun, output: string): boolean {
  const failure = runFailure(run, output, stripVTControlCharacters);
  if (failure === null) {
    const exit = `exit ${String(run.exitCode)}`;
    const pass =
      run.expectOutput === undefined ? exit : `${exit}, output matches /${run.expectOutput}/`;
    console.log(`✔ ${run.id} ${pass} → ${run.transcript}`);
    return true;
  }
  console.log(`✖ ${run.id} ${failure} → ${run.transcript}`);
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (output.trim()) console.log(lines.slice(-TAIL_LINES).join("\n"));
  return false;
}

function runEvidence(argv: readonly string[]): number {
  const { id, claim, command, expectExit, expectOutput } = parseRunArgs(argv);
  const { issue, root } = ticketRepo();
  const runs = readBundle(root, issue)?.runs ?? [];
  mergeBase(root); // refuses without origin/main before the proof runs
  const { exitCode, output } = executeProof(root, command);
  const entry: EvidenceRun = {
    id,
    claim,
    command,
    expectExit,
    ...(expectOutput === undefined ? {} : { expectOutput }),
    exitCode,
    transcript: evidenceTranscriptPath(issue, id),
    sourceHash: sourceHash(root),
    changeHash: branchChangeKey(root),
  };
  writeTranscript(root, entry.transcript, output);
  writeBundle(root, issue, upsertRun(runs, entry));
  return report(entry, output) ? 0 : 1;
}

/**
 * `rerun --check`: writes nothing; exit 1 when a run is stale (`staleReason` against the branch's
 * change key, judged before any proof runs) or no longer passes.
 */
function checkEvidence(root: string, stored: readonly EvidenceRun[]): number {
  const current = branchChangeKey(root);
  let stale = 0;
  for (const r of stored) {
    const reason = staleReason(r.changeHash, current);
    if (reason === null) continue;
    console.log(`stale: ${r.id}, ${reason}`);
    stale++;
  }
  let failed = 0;
  for (const r of stored) {
    const { exitCode, output } = executeProof(root, r.command);
    if (!report({ ...r, exitCode }, output)) failed++;
  }
  if (failed > 0) {
    console.log(
      `evidence: ${String(failed)} run(s) no longer match their expected exit code or output`,
    );
  }
  if (stale > 0) {
    console.log(`evidence: ${String(stale)} run(s) stale; capture again: trellis evidence rerun`);
  }
  return failed > 0 || stale > 0 ? 1 : 0;
}

function rerunEvidence(check: boolean): number {
  const { issue, root, pattern } = ticketBranch(process.cwd(), process.env);
  if (issue === null) {
    if (!check) throw new EvidenceFailure(noBranch(pattern));
    console.log(`evidence: not on a ticket branch (${pattern}), nothing to re-run`);
    return 0;
  }
  const stored = loadRuns(root, issue);
  mergeBase(root); // refuses without origin/main before any proof runs
  if (check) return checkEvidence(root, stored);
  let failed = 0;
  const runs = stored.map((r) => {
    const { exitCode, output } = executeProof(root, r.command);
    const keys = { sourceHash: sourceHash(root), changeHash: branchChangeKey(root) };
    const updated = { ...r, exitCode, ...keys };
    writeTranscript(root, updated.transcript, output);
    if (!report(updated, output)) failed++;
    return updated;
  });
  writeBundle(root, issue, runs);
  if (failed > 0) {
    console.log(
      `evidence: ${String(failed)} run(s) no longer match their expected exit code or output`,
    );
    return 1;
  }
  return 0;
}

/** Registers the media run `id` printed as its `artifacts[]`; one line per entry. */
function registerEvidenceArtifacts(id: string | undefined): number {
  if (id === undefined || !isProofId(id)) {
    throw new UsageError(
      `proof id must look like P1, got ${id === undefined ? "none" : `"${id}"`}`,
    );
  }
  const { issue, root } = ticketRepo();
  for (const line of registerArtifacts(root, issue, id, loadRuns(root, issue))) console.log(line);
  return 0;
}

function summarizeEvidence(): number {
  const { issue, root } = ticketRepo();
  const runs = loadRuns(root, issue);
  process.stdout.write(
    renderEvidenceSummary(
      runs,
      (r) => readTranscript(root, r.transcript),
      stripVTControlCharacters,
    ),
  );
  return 0;
}

/** Writes the page of the registered media; a page left by an earlier build goes first. */
function buildEvidencePage(): number {
  const { issue, root } = ticketRepo();
  removePage(root, issue);
  console.log(writePage(root, issue, loadRuns(root, issue), shortHead(root)));
  return 0;
}

/** Runs one subcommand; refusals and usage errors are printed and exit 1. */
function exitCodeOf(name: string, action: () => number): number {
  try {
    return action();
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`evidence ${name}: ${error.message}\n${USAGE}`);
      return 1;
    }
    if (error instanceof EvidenceFailure) {
      console.error(`evidence ${name}: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

/**
 * `trellis evidence run|rerun|summary|artifacts|page`. `run` takes its arguments verbatim (`passThroughOptions`),
 * so `--` and the command's own flags reach `parseRunArgs`; that needs positional options on every
 * ancestor command.
 */
export function evidenceCommand(): Command {
  const evidence = new Command("evidence")
    .description(
      "capture and re-run proof runs in .trellis/evidence/<N>/ of a ticket branch (<N> after policy.branchPrefix)",
    )
    .enablePositionalOptions();
  evidence
    .command("run")
    .description("run a proof command and record it as the run of a proof criterion")
    .usage('<P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>')
    .argument("[args...]", "proof id, claim, flags, `--`, and the command")
    .passThroughOptions()
    .allowUnknownOption()
    .action((args: string[]) => {
      process.exitCode = exitCodeOf("run", () => runEvidence(args));
    });
  evidence
    .command("rerun")
    .description("re-run every stored proof command and update the bundle")
    .option(
      "--check",
      "write nothing; also fail on runs whose changeHash is not the branch's change key now (stale)",
    )
    .action(({ check }: { check?: boolean }) => {
      process.exitCode = exitCodeOf("rerun", () => rerunEvidence(check === true));
    });
  evidence
    .command("summary")
    .description("print the bundle as Markdown for a PR body")
    .action(() => {
      process.exitCode = exitCodeOf("summary", summarizeEvidence);
    });
  evidence
    .command("artifacts")
    .description(
      "record the screenshots, videos and traces a run's transcript names in `artifact:` lines as its artifacts",
    )
    .argument("[P-id]", "the proof id whose transcript names the files")
    .action((id: string | undefined) => {
      process.exitCode = exitCodeOf("artifacts", () => registerEvidenceArtifacts(id));
    });
  evidence
    .command("page")
    .description(
      "write one self-contained HTML page with the registered videos, chapters, screenshots and traces to .trellis/.cache/evidence/<N>/evidence-<N>.html",
    )
    .action(() => {
      process.exitCode = exitCodeOf("page", buildEvidencePage);
    });
  return evidence;
}
