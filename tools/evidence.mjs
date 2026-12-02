// The proof command agents, `ship` and CI type. This repository's rules run here first: the
// argument parsing with its repeated-flag usage error (#91), the proof-command rule (#226) and the
// `--expect-output` warning (#280) on `run`, the stored-run refusal (#229) on `rerun`. Then `run`,
// `rerun` (with `--refresh`) and `summary` are the vendored product's (`aletha evidence`, #402),
// whose output and exit code pass through; this module checks the record it leaves and fails
// closed when the bundle is missing or its outcome does not match the record. `rerun --check`
// stays here: the product's also judges staleness, which `gate-exec` does not (#403 decides).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runBundle } from "./lib/bundle.mjs";
import { changeKey } from "./lib/change-key.mjs";
import { bundlePath, isProofId, patternError, runFailure } from "./lib/evidence-bundle.mjs";
import { EvidenceFailure as Failure, readValid, withBundleLock } from "./lib/evidence-write.mjs";
import { vacuousMatches, vacuousWarnings } from "./lib/expect-output.mjs";
import { CONFIG_ENV as APP_CONFIG_ENV } from "./identity/app-token.mjs";
import { TOKEN_VAR } from "./identity/session-check.mjs";
import { branchPattern, ticketBranch } from "./lib/git.mjs";
import { proofRefusal, storedRunRefusals } from "./lib/proof-command.mjs";
import { ROOT, run } from "./lib/sh.mjs";

const USAGE = `usage:
  node tools/evidence.mjs run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>
    each flag at most once; join several output patterns into one regex with [\\s\\S]*
  node tools/evidence.mjs rerun [--check | --refresh]
  node tools/evidence.mjs summary`;

const TAIL_LINES = 40;

/** The vendored CLI of this checkout as messages name it, and the command that restores it. */
const BUNDLE_SHOWN = "tools/vendor/aletha.mjs";
const RESTORE = `restore it: git checkout origin/main -- ${BUNDLE_SHOWN}`;

/** One argument is a shell script as written; several are quoted where needed and joined. */
export function shellJoin(args) {
  if (args.length === 1) return args[0];
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

function lines(text) {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
}

function tail(text, n) {
  return lines(text).slice(-n).join("\n");
}

/** Set for every proof command, so a gate run inside a proof skips its own evidence check. */
export const EVIDENCE_RUN_ENV = "ALETHA_EVIDENCE_RUN";

/**
 * The App config of every proof command: a path below `/dev/null`, which can never hold a file.
 * Dropping the variable is not enough: `tools/identity/app-token.mjs` would fall back to the
 * default config under `HOME` and mint an installation token.
 */
export const NO_APP_CONFIG = "/dev/null/aletha-agent-app.json";

/**
 * Variables a proof never inherits besides the token names (`TOKEN_VAR`), as the agent-session
 * launcher withholds them (`sessionEnv` in `tools/identity/agent-session.mjs`): git config from
 * the environment, which can carry an `http.extraheader` with a token, and the owner's SSH agent.
 */
const WITHHELD_VARS = ["GIT_CONFIG_PARAMETERS", "SSH_AUTH_SOCK"];

/** `gh`'s config dir in every proof: below `/dev/null`, so `gh` finds no stored login (#414). */
const NO_GH_CONFIG = "/dev/null/aletha-gh-config";

/**
 * The exact environment of a proof command `rerun --check` runs: `parentEnv` without the
 * credentials the agent-session launcher withholds (every `TOKEN_VAR` name,
 * `GIT_CONFIG_PARAMETERS`, `SSH_AUTH_SOCK`; proofs are re-run in CI and must not reach GitHub),
 * with a `gh` config dir and an App config that cannot exist, colour off and `CI=1`, so a proof
 * prints the same locally and in CI. Pure; the product's `proofEnv`, which runs every other proof,
 * follows the same cases (`fixtures/evidence/proof-env-cases.json`).
 */
export function proofEnv(parentEnv) {
  const kept = Object.entries(parentEnv).filter(
    ([name]) => !TOKEN_VAR.test(name) && !WITHHELD_VARS.includes(name),
  );
  return {
    ...Object.fromEntries(kept),
    GH_CONFIG_DIR: NO_GH_CONFIG,
    [APP_CONFIG_ENV]: NO_APP_CONFIG,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    [EVIDENCE_RUN_ENV]: "1",
  };
}

/** Runs a command with bash in the repo root, stderr interleaved into stdout, in `proofEnv`. */
function execute(command) {
  const { code, out } = run("bash", ["-c", `exec 2>&1\n${command}`], {
    cwd: ROOT,
    env: proofEnv(process.env),
    replaceEnv: true,
  });
  return { exitCode: code, output: out };
}

function passText(r) {
  const exit = `exit ${r.exitCode}`;
  return r.expectOutput === undefined ? exit : `${exit}, output matches /${r.expectOutput}/`;
}

/** Prints a run's verdict and, on failure, its output; the product prints the same lines. */
function report(r, output) {
  const failure = runFailure(r, output);
  console.log(`${failure ? "✖" : "✔"} ${r.id} ${failure ?? passText(r)} → ${r.transcript}`);
  if (failure && output.trim()) {
    console.log(tail(output, TAIL_LINES));
  }
  return failure === null;
}

class UsageError extends Error {}

/** The current ticket branch (`ticketBranch`); a policy that cannot be read is a Failure naming it. */
function currentTicket() {
  try {
    return ticketBranch();
  } catch (error) {
    throw new Failure(error.message);
  }
}

function noBranch(prefix) {
  return new Failure(
    `not on a ticket branch (${branchPattern(prefix)}); start the ticket first: node tools/ticket.mjs start <N>`,
  );
}

/** The value parser of each `run` flag; it throws a UsageError naming the flag. */
const RUN_FLAGS = {
  "--expect-exit": (v) => {
    if (v === undefined || !/^\d+$/.test(v) || Number(v) > 255) {
      throw new UsageError("--expect-exit needs an exit code 0-255");
    }
    return Number(v);
  },
  "--expect-output": (v) => {
    const error = patternError(v);
    if (error) throw new UsageError(`--expect-output needs a regular expression: ${error}`);
    return v;
  },
};

/** Why a flag given twice is refused (#91): its first value would be dropped without a word. */
const REPEATED = {
  "--expect-exit": "--expect-exit given twice; a proof expects one exit code",
  "--expect-output":
    "--expect-output given twice; join the patterns into one regex with [\\s\\S]* (A[\\s\\S]*B matches A, then B)",
};

/** The flags between the claim and `--`, each at most once. */
function parseRunFlags(flags) {
  const values = new Map();
  for (let i = 0; i < flags.length; i += 2) {
    const a = flags[i];
    if (!Object.hasOwn(RUN_FLAGS, a)) {
      throw new UsageError(
        a.startsWith("--")
          ? `unknown flag ${a}`
          : `unexpected argument "${a}"; the command goes after \`--\``,
      );
    }
    if (values.has(a)) throw new UsageError(REPEATED[a]);
    values.set(a, RUN_FLAGS[a](flags[i + 1]));
  }
  return {
    expectExit: values.get("--expect-exit") ?? 0,
    expectOutput: values.get("--expect-output"),
  };
}

/** `<P-id> "<claim>" [flags] -- <command…>`: the argument after the id is always the claim. */
function parseRunArgs(argv) {
  const [id, claim, ...rest] = argv;
  if (id === undefined || claim === undefined || claim === "--") {
    throw new UsageError('expected <P-id> and "<claim>" before `--`');
  }
  if (!isProofId(id)) throw new UsageError(`proof id must look like P1, got "${id}"`);
  if (!claim.trim()) throw new UsageError("claim must not be empty");
  const sep = rest.indexOf("--");
  if (sep === -1) throw new UsageError("missing `--` before the command");
  const { expectExit, expectOutput } = parseRunFlags(rest.slice(0, sep));
  const command = shellJoin(rest.slice(sep + 1)).trim();
  if (!command) throw new UsageError("command after `--` must not be empty");
  return { id, claim: claim.trim(), command, expectExit, expectOutput };
}

/** `run` only (#280): a warning per part of `output` that the run's pattern matches vacuously. */
function warnVacuous({ id, expectOutput, expectExit }, output) {
  if (expectOutput === undefined) return;
  const findings = vacuousMatches(expectOutput, output, expectExit);
  for (const line of vacuousWarnings(id, expectOutput, findings)) console.log(line);
}

/** The bundle's record of `issue` as it is now (read under the lock), or null without one. */
function recordNow(issue) {
  return withBundleLock(ROOT, issue, () => readValid(ROOT, issue));
}

const transcriptOf = (r) => readFileSync(join(ROOT, r.transcript), "utf8");

/**
 * Passes the result of `aletha evidence <sub>` through and returns its exit code. The product's
 * own refusal (exit 1, nothing on stdout, stderr starting `evidence <sub>: `) passes as it is;
 * any other outcome must be what `judge(code)` finds in the record, else this is a Failure that
 * names the bundle and how to restore it: a bundle that exits 0 (or 1) without having written
 * what it reports, crashes (a stack trace is no refusal), or ends by a signal fails closed.
 */
function passThrough(sub, result, judge) {
  if (result.missing !== undefined) {
    throw new Failure(`${BUNDLE_SHOWN} is missing, so nothing ran; ${RESTORE}`);
  }
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  const refused =
    result.code === 1 && result.stdout === "" && result.stderr.startsWith(`evidence ${sub}: `);
  if (refused) return 1;
  const problem = result.code === 0 || result.code === 1 ? judge(result.code) : "no verdict";
  if (problem !== null) {
    throw new Failure(`${BUNDLE_SHOWN} exited ${result.code} but ${problem}; ${RESTORE}`);
  }
  return result.code;
}

/** The keys a captured run must hold as given, besides the ones the capture computes. */
const GIVEN = ["claim", "command", "expectExit", "expectOutput"];

/**
 * What is wrong with the record after the product's `run` of `entry` exited `code`, or null:
 * `stored`, the run under its id as re-read, has the given claim, command and expectations, is
 * keyed to the branch's change now, and its verdict against its transcript is the exit code's.
 */
function capturedProblem(issue, stored, entry, code) {
  if (stored === undefined) return `${bundlePath(issue)} holds no run ${entry.id}`;
  if (GIVEN.some((key) => stored[key] !== entry[key])) {
    return `the run ${entry.id} in ${bundlePath(issue)} is not this proof`;
  }
  if (stored.changeHash !== changeKey()) {
    return `the run ${entry.id} is not keyed to the branch's change now`;
  }
  const passed = runFailure(stored, transcriptOf(stored)) === null;
  return passed === (code === 0) ? null : `the run ${entry.id} ${passed ? "passes" : "fails"}`;
}

function cmdRun(argv) {
  const entry = parseRunArgs(argv);
  const refusal = proofRefusal(entry.command, entry.expectExit);
  if (refusal !== null) throw new Failure(`refused, nothing captured: ${refusal}`);
  const { issue, prefix } = currentTicket();
  if (issue === null) throw noBranch(prefix);
  const result = runBundle(["evidence", "run", ...argv]);
  let stored;
  const code = passThrough("run", result, (c) => {
    stored = recordNow(issue)?.runs.find((r) => r.id === entry.id);
    return capturedProblem(issue, stored, entry, c);
  });
  if (stored !== undefined) warnVacuous(stored, transcriptOf(stored));
  return code;
}

function loadRuns(issue) {
  const bundle = recordNow(issue);
  if (bundle === null) {
    throw new Failure(
      `no evidence in ${bundlePath(issue)}; capture it: node tools/evidence.mjs run P1 "<claim>" -- <command>`,
    );
  }
  return bundle.runs;
}

function noLongerMatchLine(failed) {
  return `evidence: ${failed} run(s) no longer match their expected exit code or output`;
}

/**
 * `rerun --check`: re-executes every proof and writes nothing; exit 1 when a run no longer matches
 * its expected exit code or output. Its last line is the count `evidence: <n> proofs pass, <m>
 * fail`, the result line CI's `Re-run evidence` step asserts (#61). Staleness is the `evidence`
 * gate check's, not this one's: the product's `--check` judges it too, so it stays here (#402).
 */
function rerunCheck(stored) {
  let failed = 0;
  for (const r of stored) {
    const { exitCode, output } = execute(r.command);
    if (!report({ ...r, exitCode }, output)) failed++;
  }
  if (failed) console.log(noLongerMatchLine(failed));
  console.log(`evidence: ${stored.length - failed} proofs pass, ${failed} fail`);
  return failed ? 1 : 0;
}

/**
 * What is wrong with the record after the product's `rerun` exited `code`, or null: every run is
 * keyed to the branch's change now (`rerun` rewrites each that is not), and some run fails
 * against its transcript exactly when the exit code is 1.
 */
function rerunProblem(issue, code) {
  const runs = recordNow(issue)?.runs ?? [];
  const current = changeKey();
  const stale = runs.filter((r) => r.changeHash !== current).map((r) => r.id);
  if (stale.length) return `the runs ${stale.join(", ")} are not keyed to the branch's change now`;
  const failing = runs.some((r) => runFailure(r, transcriptOf(r)) !== null);
  if (failing === (code === 1)) return null;
  return failing ? "a run in the record fails" : "every run in the record passes";
}

/**
 * `rerun [--refresh]` is the product's (`rewriteReason` in `packages/cli/src/evidence/rewrite.ts`):
 * it re-executes every proof and rewrites a run only for a reason. A bundle with a run that runs
 * the test suite (`storedRunRefusals`, #229) is refused first; `--check` is `rerunCheck`.
 */
function cmdRerun(argv) {
  const extra = argv.filter((a) => a !== "--check" && a !== "--refresh");
  if (extra.length) throw new UsageError(`unexpected argument ${extra[0]}`);
  const check = argv.includes("--check");
  if (check && argv.includes("--refresh")) {
    throw new UsageError("--refresh rewrites transcripts and --check writes nothing; pass one");
  }
  const { issue, prefix } = currentTicket();
  if (issue === null) {
    if (check) {
      console.log(`evidence: not on a ticket branch (${branchPattern(prefix)}), nothing to re-run`);
      return 0;
    }
    throw noBranch(prefix);
  }
  const stored = loadRuns(issue);
  const refused = storedRunRefusals(bundlePath(issue), stored);
  if (refused.length) throw new Failure(`refused, nothing re-run:\n${refused.join("\n")}`);
  if (check) return rerunCheck(stored);
  const result = runBundle(["evidence", "rerun", ...argv]);
  return passThrough("rerun", result, (code) => rerunProblem(issue, code));
}

/** What is wrong with the product's `summary` printed as `stdout`: a table row per stored run. */
function summaryProblem(runs, stdout) {
  const missing = runs.filter((r) => !stdout.includes(`\n| ${r.id} | `)).map((r) => r.id);
  return missing.length ? `its summary has no row for ${missing.join(", ")}` : null;
}

/** `summary` is the product's: Markdown for a PR body, read by `ship`. */
function cmdSummary(argv) {
  if (argv.length) throw new UsageError(`unexpected argument ${argv[0]}`);
  const { issue, prefix } = currentTicket();
  if (issue === null) throw noBranch(prefix);
  const runs = loadRuns(issue);
  const result = runBundle(["evidence", "summary"]);
  return passThrough("summary", result, (code) =>
    code === 0 ? summaryProblem(runs, result.stdout) : "a summary cannot fail",
  );
}

const COMMANDS = { run: cmdRun, rerun: cmdRerun, summary: cmdSummary };

function main(argv) {
  const [name, ...args] = argv;
  if (!Object.hasOwn(COMMANDS, name)) {
    console.error(USAGE);
    return 1;
  }
  try {
    return COMMANDS[name](args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`evidence ${name}: ${error.message}\n${USAGE}`);
      return 1;
    }
    if (error instanceof Failure) {
      console.error(`evidence ${name}: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
