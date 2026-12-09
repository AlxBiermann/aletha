import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  evidenceBundlePath,
  evidenceTranscriptPath,
  isProofId,
  renderEvidenceSummary,
  runFailure,
  staleReason,
} from "@aletha/core";
import type { EvidenceBundle, EvidenceRun } from "@aletha/core";
import { Command } from "commander";
import { UsageError, parseRunArgs } from "./args.ts";
import { registerArtifacts } from "./artifacts.ts";
import { removePage, writePage } from "./page.ts";
import { commitRuns, readBundle, readTranscript } from "./bundle.ts";
import type { WrittenRun } from "./bundle.ts";
import { withEvidenceLock } from "./lock.ts";
import { checkBundle } from "./check.ts";
import { executeProof } from "./proof.ts";
import { branchChangeKey, mergeBase } from "./change-key.ts";
import { rewriteReason } from "./rewrite.ts";
import { EvidenceFailure, shortHead, sourceHash, ticketBranch } from "./repo.ts";

// What `receipt check` shares with `evidence check`: the branch and judge rule, the change key.
export { EVIDENCE_RUN_ENV } from "./proof.ts";
export { branchChangeKey } from "./change-key.ts";
export { EvidenceFailure, judgeRoot, ticketBranch } from "./repo.ts";

const USAGE = `usage:
  aletha evidence run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>
  aletha evidence rerun [--check | --refresh]
  aletha evidence check
  aletha evidence summary
  aletha evidence artifacts <P-id>
  aletha evidence page`;

/** The refusal off a ticket branch; `pattern` is `<branchPrefix><N>-…`. */
function noBranch(pattern: string): string {
  return `not on a ticket branch (${pattern}); start the ticket first: node tools/ticket.mjs start <N>`;
}

/** Output lines of a failing run shown after its report line. */
const TAIL_LINES = 40;

/**
 * The issue of the current branch, the repo root and the policy's base, or an `EvidenceFailure`
 * off a ticket branch.
 */
function ticketRepo(): { issue: number; root: string; base: string } {
  const { issue, root, pattern, base } = ticketBranch(process.cwd(), process.env);
  if (issue === null) throw new EvidenceFailure(noBranch(pattern));
  return { issue, root, base };
}

/** The runs of the bundle of `issue`, read while the caller holds its lock; none is a refusal. */
function storedRuns(root: string, issue: number): EvidenceBundle["runs"] {
  const bundle = readBundle(root, issue);
  if (bundle === null) {
    throw new EvidenceFailure(
      `no evidence in ${evidenceBundlePath(issue)}; capture it: aletha evidence run P1 "<claim>" -- <command>`,
    );
  }
  return bundle.runs;
}

/** `storedRuns` under the bundle's lock, so no writer's half-done write is read (#542). */
function loadRuns(root: string, issue: number): EvidenceBundle["runs"] {
  return withEvidenceLock(root, issue, () => storedRuns(root, issue));
}

/**
 * Prints the result line of a run, with `note` after the transcript path (and the tail of its
 * output when it failed); true if it passed.
 */
function report(run: EvidenceRun, output: string, note = ""): boolean {
  const failure = runFailure(run, output, stripVTControlCharacters);
  const exit = `exit ${String(run.exitCode)}`;
  const pass =
    run.expectOutput === undefined ? exit : `${exit}, output matches /${run.expectOutput}/`;
  const line = `${failure === null ? "✔" : "✖"} ${run.id} ${failure ?? pass} → ${run.transcript}`;
  console.log(note === "" ? line : `${line} (${note})`);
  if (failure === null) return true;
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (output.trim()) console.log(lines.slice(-TAIL_LINES).join("\n"));
  return false;
}

function runEvidence(argv: readonly string[]): number {
  const { id, claim, command, expectExit, expectOutput } = parseRunArgs(argv);
  const { issue, root, base } = ticketRepo();
  withEvidenceLock(root, issue, () => readBundle(root, issue)); // refuses an invalid bundle
  mergeBase(root, base); // refuses without the base ref before the proof runs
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
    changeHash: branchChangeKey(root, base),
  };
  commitRuns(root, issue, [{ run: entry, output }]);
  return report(entry, output) ? 0 : 1;
}

/**
 * `rerun --check`: writes nothing; exit 1 when a run is stale (`staleReason` against the branch's
 * change key, judged before any proof runs) or no longer passes. The count
 * `evidence: <n> proofs pass, <m> fail` follows the runs, as Stage 0's last line (#61); the stale
 * summary comes after it, so a stale record never ends on the count CI accepts.
 */
function checkEvidence(root: string, base: string, stored: readonly EvidenceRun[]): number {
  const current = branchChangeKey(root, base);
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
  console.log(`evidence: ${String(stored.length - failed)} proofs pass, ${String(failed)} fail`);
  if (stale > 0) {
    console.log(`evidence: ${String(stale)} run(s) stale; capture again: aletha evidence rerun`);
  }
  return failed > 0 || stale > 0 ? 1 : 0;
}

/**
 * Runs a stored proof again and keeps the run byte-identical, transcript included, unless
 * `rewriteReason` names a reason; then returns it with the fresh exit code and keys, and its
 * output for the transcript `commitRuns` writes. Prints the run's line with `transcript kept` or
 * the reason.
 */
function rerunOne(
  root: string,
  base: string,
  stored: EvidenceRun,
  refresh: boolean,
): { run: EvidenceRun; rewritten: boolean; passed: boolean; output: string } {
  const { exitCode, output } = executeProof(root, stored.command);
  const current = branchChangeKey(root, base);
  const storedTranscript = readFileSync(join(root, stored.transcript), "utf8");
  const reason = rewriteReason({ stored, storedTranscript, exitCode, output, current, refresh });
  if (reason === null) {
    const passed = report(stored, output, "transcript kept");
    return { run: stored, rewritten: false, passed, output };
  }
  const run = { ...stored, exitCode, sourceHash: sourceHash(root), changeHash: current };
  const passed = report(run, output, `transcript rewritten: ${reason}`);
  return { run, rewritten: true, passed, output };
}

/**
 * Writes the runs `rerun` rewrote, by id, into the bundle as re-read under the lock (#542); a run
 * another `run` replaced while the proofs ran keeps that newer run, and the rewrite is dropped.
 */
function commitRewritten(root: string, issue: number, written: readonly WrittenRun[]): void {
  for (const id of commitRuns(root, issue, written)) {
    console.log(
      `${id}: rewrite dropped; a run of ${id} was captured while rerun ran, and it stays`,
    );
  }
}

/**
 * `rerun`: runs every stored proof again and rewrites only the runs `rewriteReason` names;
 * `evidence.json` is written only when one was rewritten, and then by `commitRewritten`: a `run`
 * that landed while the proofs ran stays. `--refresh` rewrites all; `--check` writes nothing
 * (`checkEvidence`); the two exclude each other.
 */
function rerunEvidence(check: boolean, refresh: boolean): number {
  if (check && refresh) {
    throw new UsageError("--refresh rewrites transcripts and --check writes nothing; pass one");
  }
  const { issue, root, pattern, base } = ticketBranch(process.cwd(), process.env);
  if (issue === null) {
    if (!check) throw new EvidenceFailure(noBranch(pattern));
    console.log(`evidence: not on a ticket branch (${pattern}), nothing to re-run`);
    return 0;
  }
  const stored = loadRuns(root, issue);
  mergeBase(root, base); // refuses without the base ref before any proof runs
  if (check) return checkEvidence(root, base, stored);
  let failed = 0;
  const written: WrittenRun[] = [];
  stored.forEach((r) => {
    const result = rerunOne(root, base, r, refresh);
    if (!result.passed) failed++;
    if (result.rewritten) written.push({ run: result.run, output: result.output, replaces: r });
  });
  if (written.length > 0) commitRewritten(root, issue, written);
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
  const lines = withEvidenceLock(root, issue, () =>
    registerArtifacts(root, issue, id, storedRuns(root, issue)),
  );
  for (const line of lines) console.log(line);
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
 * `aletha evidence run|check|rerun|summary|artifacts|page`. `run` takes its arguments verbatim (`passThroughOptions`),
 * so `--` and the command's own flags reach `parseRunArgs`; that needs positional options on every
 * ancestor command.
 */
export function evidenceCommand(): Command {
  const evidence = new Command("evidence")
    .description(
      "capture and re-run proof runs in .aletha/evidence/<N>/ of a ticket branch (<N> after policy.branchPrefix)",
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
    .command("check")
    .description("judge the stored runs as data, without running a proof or writing")
    .action(() => {
      process.exitCode = exitCodeOf("check", () => checkBundle(process.cwd(), process.env));
    });
  evidence
    .command("rerun")
    .description(
      "re-run every stored proof command; rewrite a run only when its change key, exit code or output verdict changed",
    )
    .option(
      "--check",
      "write nothing; also fail on runs whose changeHash is not the branch's change key now (stale)",
    )
    .option("--refresh", "rewrite every run, also the unchanged ones")
    .action(({ check, refresh }: { check?: boolean; refresh?: boolean }) => {
      process.exitCode = exitCodeOf("rerun", () => rerunEvidence(check === true, refresh === true));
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
      "write one self-contained HTML page with the registered videos, chapters, screenshots and traces to .aletha/.cache/evidence/<N>/evidence-<N>.html",
    )
    .action(() => {
      process.exitCode = exitCodeOf("page", buildEvidencePage);
    });
  return evidence;
}
