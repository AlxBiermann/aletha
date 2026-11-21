// Driver of features/gate-run.md: `trellis gate run`. Contract: ../SKILL.md.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectExact, expectRun, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["gate/green.json", "gate/red.json", "gate/invalid.json"];

const RED_REPORT = [
  "✔ always-green",
  "✖ always-red",
  "",
  "✖ always-red",
  "red on purpose",
  "fix: make it green",
  "",
  "gate: RED (always-red)",
  "",
].join("\n");
const VALID_IDS = "valid: always-green, always-red";

/** A check running `node -e <script>`; the script holds no `$`, `"` or backtick. */
function nodeCheck(id, script, fix) {
  return { id, run: `node -e ${JSON.stringify(script)}`, ...(fix ? { fix } : {}) };
}

/** Checks for the report's edges: cwd, colour, ANSI and CRLF, the 40-line cap, no output, a signal. */
const EDGE_CHECKS = [
  nodeCheck("in-cwd", "require('node:fs').accessSync('green.json')"),
  nodeCheck(
    "colour-off",
    "console.log(process.env.NO_COLOR + process.env.FORCE_COLOR); process.exit(1)",
  ),
  nodeCheck(
    "ansi",
    "process.stdout.write('\\u001b[31mred\\u001b[0m\\r\\n'); console.error('to stderr'); process.exit(1)",
    "strip it",
  ),
  nodeCheck("long", "for (let i = 1; i <= 45; i++) console.log('line ' + i); process.exit(1)"),
  nodeCheck("silent", "process.exit(2)"),
  { id: "killed", run: "echo before; kill -9 $$" },
];

const EDGE_REPORT = [
  "✔ in-cwd",
  "✖ colour-off",
  "✖ ansi",
  "✖ long",
  "✖ silent",
  "✖ killed",
  "",
  "✖ colour-off",
  "10",
  "",
  "✖ ansi",
  "red",
  "to stderr",
  "fix: strip it",
  "",
  "✖ long",
  ...Array.from({ length: 40 }, (_, i) => `line ${i + 1}`),
  "… 5 more lines (run the check alone to see all)",
  "",
  "✖ silent",
  "(no output)",
  "",
  "✖ killed",
  "before",
  "killed by SIGKILL",
  "",
  "gate: RED (colour-off, ansi, long, silent, killed)",
  "",
].join("\n");

export default function drive() {
  withFixtures(["gate"], (dir) => {
    expectExact({
      label: "a green config prints the green report",
      args: ["gate", "run", "--config", "green.json"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectExact({
      label: "a red check prints its output and fix in Stage 0's layout",
      args: ["gate", "run", "--config", "red.json"],
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    expectRun({
      label: "an invalid config is refused with its key path",
      args: ["gate", "run", "--config", "invalid.json"],
      cwd: dir,
      exit: 1,
      includes: ["gate config invalid: invalid.json\n", "  checks.1.run: "],
    });
    expectExact({
      label: "without .trellis/gate.json and --config the gate refuses",
      args: ["gate", "run"],
      cwd: dir,
      exit: 1,
      out: "gate: no config at .trellis/gate.json; create it or pass --config\n",
    });
    mkdirSync(join(dir, ".trellis"));
    cpSync(join(dir, "red.json"), join(dir, ".trellis/gate.json"));
    expectExact({
      label: "the default config is .trellis/gate.json; --only runs the named checks",
      args: ["gate", "run", "--only", "always-green"],
      cwd: dir,
      exit: 0,
      out: "✔ always-green\n\ngate: GREEN\n",
    });
    expectExact({
      label: "--only in another order keeps the file order",
      args: ["gate", "run", "--only", "always-red,always-green"],
      cwd: dir,
      exit: 1,
      out: RED_REPORT,
    });
    expectExact({
      label: "an unknown --only id is refused",
      args: ["gate", "run", "--only", "nope"],
      cwd: dir,
      exit: 1,
      out: `unknown check id(s): nope; ${VALID_IDS}\n`,
    });
    expectExact({
      label: "an empty --only list is refused",
      args: ["gate", "run", "--only", ","],
      cwd: dir,
      exit: 1,
      out: `unknown check id(s): (none given); ${VALID_IDS}\n`,
    });
    writeFileSync(join(dir, "edges.json"), JSON.stringify({ schema: 1, checks: EDGE_CHECKS }));
    expectExact({
      label:
        "every check runs in the cwd with colour off; output is cleaned, capped, and explained",
      args: ["gate", "run", "--config", "edges.json"],
      cwd: dir,
      exit: 1,
      out: EDGE_REPORT,
    });
  });
}
