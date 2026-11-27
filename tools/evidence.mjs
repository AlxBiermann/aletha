import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branchKeys, keyCurrent } from "./lib/change-key.mjs";
import {
  bundlePath,
  isProofId,
  outputMatches,
  patternError,
  readBundle,
  runFailure,
  sortRuns,
  transcriptPath,
} from "./lib/evidence-bundle.mjs";
import { vacuousMatches, vacuousWarnings } from "./lib/expect-output.mjs";
import { CONFIG_ENV as APP_CONFIG_ENV } from "./identity/app-token.mjs";
import { TOKEN_VAR } from "./identity/session-check.mjs";
import { branchPattern, ticketBranch } from "./lib/git.mjs";
import { proofRefusal, storedRunRefusals } from "./lib/proof-command.mjs";
import { ROOT, run } from "./lib/sh.mjs";
import { sourceHash } from "./lib/source-hash.mjs";

const USAGE = `usage:
  node tools/evidence.mjs run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>
    each flag at most once; join several output patterns into one regex with [\\s\\S]*
  node tools/evidence.mjs rerun [--check | --refresh]
  node tools/evidence.mjs summary`;

export const SUMMARY_LINES = 60;
const TAIL_LINES = 40;

/** One argument is a shell script as written; several are quoted where needed and joined. */
export function shellJoin(args) {
  if (args.length === 1) return args[0];
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/** Replaces the run with the same id, or adds it; runs come back ordered by id number. */
export function upsertRun(runs, entry) {
  return sortRuns([...runs.filter((r) => r.id !== entry.id), entry]);
}

/** The `--expect-output` verdict of `output`: "none" without a regex, else whether it matches. */
function outputVerdict(pattern, output) {
  if (pattern === undefined) return "none";
  return outputMatches(pattern, output) ? "match" : "no match";
}

/**
 * Why `rerun` rewrites a stored run (its transcript, `exitCode`, `sourceHash` and `changeHash`), or
 * null to keep it byte-identical. A run is unchanged when its stored `changeHash` is current against
 * `keys` (`branchKeys` now: the branch's own change is as it was) and is the key a new record holds
 * (`keys.record`), the fresh `exitCode` equals the stored one, and the `--expect-output` verdict of
 * the fresh `output` equals that of `storedTranscript`. So neither a line that changes on every run
 * (a duration, a temp path) nor a merge of `main` that changes nothing in or next to the branch's
 * hunks makes a new evidence commit; a run without `changeHash` (recorded before it existed) is
 * rewritten once, and so is a run holding the other key (the content key of #155 once the judge
 * knows the change key). Accepted limit: a run without `--expect-output` whose output changed while
 * the branch's change and the exit code did not keeps its earlier transcript; its content was never
 * asserted. `refresh` rewrites. Pure.
 */
export function rewriteReason({ stored, storedTranscript, exitCode, output, keys, refresh }) {
  if (refresh) return "--refresh";
  if (stored.changeHash === undefined) return "no changeHash";
  if (!keyCurrent(stored.changeHash, keys)) return "the branch's change differs";
  if (stored.changeHash !== keys.record) return "recorded with the other key";
  if (exitCode !== stored.exitCode) return `exit code ${stored.exitCode} → ${exitCode}`;
  const before = outputVerdict(stored.expectOutput, storedTranscript);
  const after = outputVerdict(stored.expectOutput, output);
  if (before === after) return null;
  const regex = `/${stored.expectOutput}/`;
  return after === "match" ? `output matches ${regex} now` : `output no longer matches ${regex}`;
}

function lines(text) {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
}

function tail(text, n) {
  return lines(text).slice(-n).join("\n");
}

function cell(text) {
  return String(text).replace(/\r?\n/g, " ").replaceAll("|", "\\|");
}

function codeSpan(text) {
  const t = cell(text);
  return t.includes("`") ? `\`\` ${t} \`\`` : `\`${t}\``;
}

function fence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** Summary result cell: mark, exit code, and the output regex when the run asserts one. */
function resultText(r, transcript) {
  const failure = transcript === null ? "transcript missing" : runFailure(r, transcript);
  const exit =
    r.exitCode === r.expectExit
      ? `exit ${r.exitCode}`
      : `exit ${r.exitCode}, expected ${r.expectExit}`;
  if (r.expectOutput === undefined) return `${failure ? "✖" : "✔"} ${exit}`;
  const verb = failure && r.exitCode === r.expectExit ? "does not match" : "matches";
  return `${failure ? "✖" : "✔"} ${exit}, output ${verb} ${codeSpan(`/${r.expectOutput}/`)}`;
}

/**
 * Markdown for a PR body: one table row per run, then the first SUMMARY_LINES transcript lines
 * per run. `transcriptOf(run)` returns the transcript text or null when the file is missing.
 */
export function renderSummary(runs, transcriptOf) {
  const out = ["| id | claim | command | result |", "| --- | --- | --- | --- |"];
  for (const r of runs) {
    const result = resultText(r, transcriptOf(r));
    out.push(`| ${cell(r.id)} | ${cell(r.claim)} | ${codeSpan(r.command)} | ${result} |`);
  }
  for (const r of runs) {
    const text = transcriptOf(r);
    const all = text === null ? ["(transcript missing)"] : lines(text);
    const shown = all.length === 0 ? ["(no output)"] : all.slice(0, SUMMARY_LINES);
    const body = shown.join("\n");
    const f = fence(body);
    out.push(
      "",
      `<details><summary><code>${r.id}</code> transcript</summary>`,
      "",
      `${f}text`,
      body,
      f,
    );
    if (all.length > SUMMARY_LINES) {
      out.push("", `… ${all.length - SUMMARY_LINES} more lines in \`${r.transcript}\``);
    }
    out.push("", "</details>");
  }
  return `${out.join("\n")}\n`;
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
 * The exact environment of a proof command: `parentEnv` without the credentials the agent-session
 * launcher withholds (every `TOKEN_VAR` name, `GIT_CONFIG_PARAMETERS`, `SSH_AUTH_SOCK`; proofs are
 * re-run in CI and must not reach GitHub), with a `gh` config dir and an App config that cannot
 * exist, colour off and `CI=1`, so a proof prints the same locally and in CI. Pure; the product's
 * `proofEnv` follows the same cases (`fixtures/evidence/proof-env-cases.json`).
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

function writeBundle(issue, runs) {
  const file = join(ROOT, bundlePath(issue));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schema: 1, issue, runs: sortRuns(runs) }, null, 2)}\n`);
}

function writeTranscript(path, output) {
  const file = join(ROOT, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, output);
}

function passText(r) {
  const exit = `exit ${r.exitCode}`;
  return r.expectOutput === undefined ? exit : `${exit}, output matches /${r.expectOutput}/`;
}

/** Prints a run's verdict (with `note` after the transcript path) and, on failure, its output. */
function report(r, output, note = "") {
  const failure = runFailure(r, output);
  const line = `${failure ? "✖" : "✔"} ${r.id} ${failure ?? passText(r)} → ${r.transcript}`;
  console.log(note ? `${line} (${note})` : line);
  if (failure && output.trim()) {
    console.log(tail(output, TAIL_LINES));
  }
  return failure === null;
}

class UsageError extends Error {}

class Failure extends Error {}

function bundleFailure(errors) {
  return new Failure(
    `the evidence bundle is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}\nfix or remove the named entries, then capture again`,
  );
}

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
    `not on an ${branchPattern(prefix)} branch; start the ticket first: node tools/ticket.mjs start <N>`,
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

function cmdRun(argv) {
  const { id, claim, command, expectExit, expectOutput } = parseRunArgs(argv);
  const refusal = proofRefusal(command, expectExit);
  if (refusal !== null) throw new Failure(`refused, nothing captured: ${refusal}`);
  const { issue, prefix } = currentTicket();
  if (issue === null) throw noBranch(prefix);
  const { bundle, errors } = readBundle(ROOT, issue);
  if (errors.length) throw bundleFailure(errors);
  const { exitCode, output } = execute(command);
  const transcript = transcriptPath(issue, id);
  const entry = {
    id,
    claim,
    command,
    expectExit,
    ...(expectOutput === undefined ? {} : { expectOutput }),
    exitCode,
    transcript,
    sourceHash: sourceHash(),
    changeHash: branchKeys().record,
  };
  writeTranscript(transcript, output);
  writeBundle(issue, upsertRun(bundle?.runs ?? [], entry));
  const passed = report(entry, output);
  warnVacuous(entry, output);
  return passed ? 0 : 1;
}

function loadRuns(issue) {
  const { bundle, errors } = readBundle(ROOT, issue);
  if (errors.length) throw bundleFailure(errors);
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
 * fail`, the result line CI's `Re-run evidence` step asserts (#61).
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
 * `rerun`: re-executes every proof and rewrites only the runs `rewriteReason` names; the bundle
 * file is written only when one was rewritten. `--refresh` rewrites all. `--check` is `rerunCheck`.
 * A bundle with a run that runs the test suite (`storedRunRefusals`, #229) is refused before any
 * proof executes.
 */
function cmdRerun(argv) {
  const extra = argv.filter((a) => a !== "--check" && a !== "--refresh");
  if (extra.length) throw new UsageError(`unexpected argument ${extra[0]}`);
  const check = argv.includes("--check");
  const refresh = argv.includes("--refresh");
  if (check && refresh) {
    throw new UsageError("--refresh rewrites transcripts and --check writes nothing; pass one");
  }
  const { issue, prefix } = currentTicket();
  if (issue === null) {
    if (check) {
      console.log(`evidence: not an ${branchPattern(prefix)} branch, nothing to re-run`);
      return 0;
    }
    throw noBranch(prefix);
  }
  const stored = loadRuns(issue);
  const refused = storedRunRefusals(bundlePath(issue), stored);
  if (refused.length) throw new Failure(`refused, nothing re-run:\n${refused.join("\n")}`);
  if (check) return rerunCheck(stored);
  let failed = 0;
  let rewritten = 0;
  const runs = stored.map((r) => {
    const { exitCode, output } = execute(r.command);
    const keys = branchKeys();
    const storedTranscript = readFileSync(join(ROOT, r.transcript), "utf8");
    const args = { stored: r, storedTranscript, exitCode, output, keys, refresh };
    const reason = rewriteReason(args);
    if (reason === null) {
      if (!report(r, output, "transcript kept")) failed++;
      return r;
    }
    const updated = { ...r, exitCode, sourceHash: sourceHash(), changeHash: keys.record };
    writeTranscript(updated.transcript, output);
    rewritten++;
    if (!report(updated, output, `transcript rewritten: ${reason}`)) failed++;
    return updated;
  });
  if (rewritten) writeBundle(issue, runs);
  if (failed) {
    console.log(noLongerMatchLine(failed));
    return 1;
  }
  return 0;
}

function cmdSummary(argv) {
  if (argv.length) throw new UsageError(`unexpected argument ${argv[0]}`);
  const { issue, prefix } = currentTicket();
  if (issue === null) throw noBranch(prefix);
  const runs = loadRuns(issue);
  const transcriptOf = (r) => {
    const file = join(ROOT, r.transcript);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  process.stdout.write(renderSummary(runs, transcriptOf));
  return 0;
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
