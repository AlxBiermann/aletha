// Stop gate for agent sessions: on an `agent/*` branch a session may only end on a green gate.
// Usage: node tools/hooks/stop.mjs --harness claude|omp  (optional hook JSON on stdin; exit always 0)
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { currentBranch, issueFromBranch } from "../lib/git.mjs";
import { ROOT, run } from "../lib/sh.mjs";

const CACHE_DIR = path.join(ROOT, ".trellis", ".cache");
const LAST_FILE = path.join(CACHE_DIR, "stop-last");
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

function readLastHash() {
  try {
    return fs.readFileSync(LAST_FILE, "utf8").trim();
  } catch {
    return null;
  }
}

function clearLastHash() {
  fs.rmSync(LAST_FILE, { force: true });
}

function decide(stopHookActive) {
  const branch = currentBranch();
  if (!branch.startsWith("agent/")) return { block: false };
  const issue = issueFromBranch(branch);
  if (issue !== null && fs.existsSync(path.join(CACHE_DIR, `blocked-${issue}`))) {
    return { block: false };
  }

  const gate = run("node", ["tools/gate/run.mjs"], { timeout: GATE_TIMEOUT_MS });
  if (gate.code === 0) {
    clearLastHash();
    return { block: false };
  }

  const output = gate.code === 124 ? `${gate.out}\ngate: timed out after 150 s` : gate.out;
  const report = capLines(output, MAX_REPORT_LINES);
  const hash = reportHash(report);
  if (!stopHookActive) {
    clearLastHash();
  } else if (readLastHash() === hash) {
    clearLastHash();
    return { block: false };
  } else {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(LAST_FILE, `${hash}\n`);
  }

  const n = issue ?? "<N>";
  const reason =
    `${report}\n\nFix the cause, then finish with \`node tools/ticket.mjs ship\`. ` +
    `Blocked on a human decision: \`node tools/ticket.mjs block ${n} "<question>"\`.`;
  return { block: true, reason };
}

function main() {
  const { values } = parseArgs({ options: { harness: { type: "string" } } });
  const harness = values.harness;
  if (harness !== "claude" && harness !== "omp") {
    process.stderr.write("stop: usage: node tools/hooks/stop.mjs --harness claude|omp\n");
    return;
  }
  const input = readHookInput();
  const verdict = decide(input.stop_hook_active === true);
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
