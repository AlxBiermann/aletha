// Stop gate for agent sessions: on a ticket branch (`<branchPrefix><N>-…`, prefix from
// `.trellis/policy.json`) a session may only end on a green gate.
// Usage: node tools/hooks/stop.mjs --harness claude|omp  (optional hook JSON on stdin; exit always 0)
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ticketBranch } from "../lib/git.mjs";
import { POLICY_FILE } from "../lib/policy.mjs";
import { ROOT, run } from "../lib/sh.mjs";

const GATE_TIMEOUT_MS = 150_000;
const MAX_REPORT_LINES = 60;

function readHookInput() {
  if (process.stdin.isTTY) return {};
  try {
    const text = fs.readFileSync(0, "utf8").trim();
    const input = text ? JSON.parse(text) : {};
    return input !== null && typeof input === "object" ? input : {};
  } catch {
    return {};
  }
}

function capLines(text, max) {
  const lines = text.trimEnd().split("\n");
  if (lines.length <= max) return lines.join("\n");
  const omitted = lines.length - (max - 1);
  return [...lines.slice(0, max - 2), `… ${omitted} more lines`, lines.at(-1)].join("\n");
}

// Durations and clock times differ between otherwise identical gate runs.
const VOLATILE = /\d+(\.\d+)?\s?(ms|s)\b|\d{1,2}:\d{2}:\d{2}/g;

function reportHash(report) {
  return createHash("sha256").update(report.replace(VOLATILE, "<t>")).digest("hex");
}

function readLastHash(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

/**
 * The stop verdict for the checkout at `root`: `{ block: false }`, or `{ block: true, reason }`.
 * A policy that cannot be read blocks: without its branch prefix no branch is known to be safe.
 */
export function decide({ stopHookActive = false, root = ROOT, env = process.env } = {}) {
  const cacheDir = path.join(root, ".trellis", ".cache");
  const lastFile = path.join(cacheDir, "stop-last");
  let report;
  let next;
  let target = null;
  try {
    target = ticketBranch({ root, env, policyRoot: root });
  } catch (error) {
    report = `stop: ${error.message}`;
    // ship and block read the same policy, so they would refuse too.
    next = `A policy that cannot be read keeps the stop gate closed; fix ${POLICY_FILE}.`;
  }
  if (target !== null) {
    if (target.issue === null) return { block: false };
    const n = target.issue;
    if (fs.existsSync(path.join(cacheDir, `blocked-${n}`))) return { block: false };
    const gate = run("node", ["tools/gate/run.mjs"], { cwd: root, timeout: GATE_TIMEOUT_MS });
    if (gate.code === 0) {
      fs.rmSync(lastFile, { force: true });
      return { block: false };
    }
    const output = gate.code === 124 ? `${gate.out}\ngate: timed out after 150 s` : gate.out;
    report = capLines(output, MAX_REPORT_LINES);
    next =
      "Fix the cause, then finish with `node tools/ticket.mjs ship`. " +
      `Blocked on a human decision: \`node tools/ticket.mjs block ${n} "<question>"\`.`;
  }

  const hash = reportHash(report);
  if (!stopHookActive) {
    fs.rmSync(lastFile, { force: true });
  } else if (readLastHash(lastFile) === hash) {
    fs.rmSync(lastFile, { force: true });
    return { block: false };
  } else {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(lastFile, `${hash}\n`);
  }

  return { block: true, reason: `${report}\n\n${next}` };
}

function main() {
  const { values } = parseArgs({ options: { harness: { type: "string" } } });
  const harness = values.harness;
  if (harness !== "claude" && harness !== "omp") {
    process.stderr.write("stop: usage: node tools/hooks/stop.mjs --harness claude|omp\n");
    return;
  }
  const input = readHookInput();
  const verdict = decide({ stopHookActive: input.stop_hook_active === true });
  if (harness === "omp") {
    process.stdout.write(`${JSON.stringify(verdict)}\n`);
  } else if (verdict.block) {
    process.stdout.write(`${JSON.stringify({ decision: "block", reason: verdict.reason })}\n`);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`stop: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exitCode = 0;
}
