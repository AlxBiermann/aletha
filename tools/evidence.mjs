import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { issueFromBranch } from "./lib/git.mjs";
import { ROOT, run } from "./lib/sh.mjs";
import { sourceHash } from "./lib/source-hash.mjs";

const USAGE = `usage:
  node tools/evidence.mjs run <P-id> "<claim>" [--expect-exit <n>] -- <command…>
  node tools/evidence.mjs rerun [--check]
  node tools/evidence.mjs summary`;

const NO_BRANCH =
  "not on an agent/<N>-… branch; start the ticket first: node tools/ticket.mjs start <N>";

export const SUMMARY_LINES = 60;
const TAIL_LINES = 40;

/** Repo-relative POSIX path of the evidence bundle for an issue. */
export function bundlePath(issue) {
  return `.trellis/evidence/${issue}/evidence.json`;
}

/** Repo-relative POSIX path of a run's transcript. */
export function transcriptPath(issue, id) {
  return `.trellis/evidence/${issue}/${id}.txt`;
}

/** One argument is a shell script as written; several are quoted where needed and joined. */
export function shellJoin(args) {
  if (args.length === 1) return args[0];
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/** Replaces the run with the same id in place, or appends it. */
export function upsertRun(runs, entry) {
  const i = runs.findIndex((r) => r.id === entry.id);
  return i === -1 ? [...runs, entry] : runs.with(i, entry);
}

function lines(text) {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
}

function tail(text, n) {
  return lines(text).slice(-n).join("\n");
}

function outcome(r) {
  return r.exitCode === r.expectExit
    ? `exit ${r.exitCode}`
    : `exit ${r.exitCode}, expected ${r.expectExit}`;
}

function resultText(r) {
  return `${r.exitCode === r.expectExit ? "✔" : "✖"} ${outcome(r)}`;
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

/**
 * Markdown for a PR body: one table row per run, then the first SUMMARY_LINES transcript lines
 * per run. `transcriptOf(run)` returns the transcript text or null when the file is missing.
 */
export function renderSummary(runs, transcriptOf) {
  const out = ["| id | claim | command | result |", "| --- | --- | --- | --- |"];
  for (const r of runs) {
    out.push(`| ${cell(r.id)} | ${cell(r.claim)} | ${codeSpan(r.command)} | ${resultText(r)} |`);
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
export const EVIDENCE_RUN_ENV = "TRELLIS_EVIDENCE_RUN";

/** Runs a command with bash in the repo root, stderr interleaved into stdout. */
function execute(command) {
  const { code, out } = run("bash", ["-c", `exec 2>&1\n${command}`], {
    cwd: ROOT,
    env: { [EVIDENCE_RUN_ENV]: "1" },
  });
  return { exitCode: code, output: out };
}

function readBundle(issue) {
  const file = join(ROOT, bundlePath(issue));
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeBundle(bundle) {
  const file = join(ROOT, bundlePath(bundle.issue));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify(bundle, null, 2)}\n`);
}

function writeTranscript(path, output) {
  const file = join(ROOT, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, output);
}

function report(r, output) {
  const ok = r.exitCode === r.expectExit;
  console.log(`${ok ? "✔" : "✖"} ${r.id} ${outcome(r)} → ${r.transcript}`);
  if (!ok && output.trim()) {
    console.log(tail(output, TAIL_LINES));
  }
  return ok;
}

class UsageError extends Error {}

class Failure extends Error {}

function parseRunArgs(argv) {
  const sep = argv.indexOf("--");
  if (sep === -1) throw new UsageError("missing `--` before the command");
  const head = argv.slice(0, sep);
  const command = shellJoin(argv.slice(sep + 1)).trim();
  const positional = [];
  let expectExit = 0;
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === "--expect-exit") {
      const v = head[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) > 255) {
        throw new UsageError("--expect-exit needs an exit code 0-255");
      }
      expectExit = Number(v);
    } else if (a.startsWith("--")) {
      throw new UsageError(`unknown flag ${a}`);
    } else {
      positional.push(a);
    }
  }
  const [id, claim] = positional;
  if (positional.length !== 2) throw new UsageError('expected <P-id> and "<claim>"');
  if (!/^P\d+$/.test(id)) throw new UsageError(`proof id must look like P1, got "${id}"`);
  if (!claim.trim()) throw new UsageError("claim must not be empty");
  if (!command) throw new UsageError("command after `--` must not be empty");
  return { id, claim: claim.trim(), command, expectExit };
}

function cmdRun(argv) {
  const { id, claim, command, expectExit } = parseRunArgs(argv);
  const issue = issueFromBranch();
  if (issue === null) throw new Failure(NO_BRANCH);
  const { exitCode, output } = execute(command);
  const transcript = transcriptPath(issue, id);
  writeTranscript(transcript, output);
  const entry = {
    id,
    claim,
    command,
    expectExit,
    exitCode,
    transcript,
    sourceHash: sourceHash(),
  };
  const bundle = readBundle(issue) ?? { schema: 1, issue, runs: [] };
  writeBundle({ schema: 1, issue, runs: upsertRun(bundle.runs, entry) });
  return report(entry, output) ? 0 : 1;
}

function loadRuns(issue) {
  const bundle = readBundle(issue);
  if (bundle === null || !Array.isArray(bundle.runs) || bundle.runs.length === 0) {
    throw new Failure(
      `no evidence in ${bundlePath(issue)}; capture it: node tools/evidence.mjs run P1 "<claim>" -- <command>`,
    );
  }
  return bundle;
}

function cmdRerun(argv) {
  const extra = argv.filter((a) => a !== "--check");
  if (extra.length) throw new UsageError(`unexpected argument ${extra[0]}`);
  const check = argv.includes("--check");
  const issue = issueFromBranch();
  if (issue === null) {
    if (check) {
      console.log("evidence: not an agent/<N>-… branch, nothing to re-run");
      return 0;
    }
    throw new Failure(NO_BRANCH);
  }
  const bundle = loadRuns(issue);
  let failed = 0;
  const runs = bundle.runs.map((r) => {
    const { exitCode, output } = execute(r.command);
    const updated = check
      ? { ...r, exitCode }
      : { ...r, exitCode, transcript: transcriptPath(issue, r.id), sourceHash: sourceHash() };
    if (!check) writeTranscript(updated.transcript, output);
    if (!report(updated, output)) failed++;
    return updated;
  });
  if (!check) writeBundle({ schema: 1, issue, runs });
  if (failed) {
    console.log(`evidence: ${failed} run(s) no longer match their expected exit code`);
    return 1;
  }
  return 0;
}

function cmdSummary(argv) {
  if (argv.length) throw new UsageError(`unexpected argument ${argv[0]}`);
  const issue = issueFromBranch();
  if (issue === null) throw new Failure(NO_BRANCH);
  const bundle = loadRuns(issue);
  const transcriptOf = (r) => {
    const file = join(ROOT, r.transcript);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  process.stdout.write(renderSummary(bundle.runs, transcriptOf));
  return 0;
}

const COMMANDS = { run: cmdRun, rerun: cmdRerun, summary: cmdSummary };

function main(argv) {
  const [name, ...args] = argv;
  const command = COMMANDS[name];
  if (!command) {
    console.error(USAGE);
    return 1;
  }
  try {
    return command(args);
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
