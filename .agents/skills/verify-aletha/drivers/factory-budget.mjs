// Driver of features/factory-budget.md: `aletha factory budget`. Contract: ../SKILL.md.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  expectExact,
  expectRun,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const AUTOMATIONS = "factory/automations/valid.json";
export const fixtures = [AUTOMATIONS];

const DATE = "2026-12-01T10:00:00Z";

function line(at, run, automation, outcome, tokens) {
  const entry = {
    schema: 1,
    at,
    run,
    automation,
    action: "agent-run",
    subject: "#12",
    head: null,
    level: null,
    policy: "a".repeat(64),
    outcome,
    reason: "drive",
    ...(tokens === undefined ? {} : { tokens }),
  };
  return `${JSON.stringify(entry)}\n`;
}

/** Makes `files` the whole content of the local branch `aletha/audit`. */
function record(cwd, files) {
  git(["branch", "-f", "aletha/audit", "main"], cwd);
  git(["branch", "-D", "aletha/audit"], cwd);
  git(["switch", "-q", "--orphan", "aletha/audit"], cwd);
  mkdirSync(join(cwd, "audit"), { recursive: true });
  commitAt(cwd, "audit", DATE, files);
  git(["switch", "-q", "main"], cwd);
}

export default function drive() {
  const cwd = makeTempDir();
  initRepo(cwd, [OWNER_MARKER]);
  commitAt(cwd, "base", DATE, { "README.md": "Widgets\n" });
  const args = ["factory", "budget", "--on", "2026-12-31"];
  expectRun({
    label: "without a budget there is nothing to print",
    args,
    cwd,
    exit: 1,
    includes: ["factory: no budget in .aletha/automations.json"],
  });
  mkdirSync(join(cwd, ".aletha"));
  copyFileSync(join(FIXTURES, AUTOMATIONS), join(cwd, ".aletha/automations.json"));
  commitAt(cwd, "automations", DATE, { "README.md": "Widgets with a factory\n" });
  expectRun({
    label: "without a log no budget is claimed",
    args,
    cwd,
    exit: 1,
    includes: ["no branch aletha/audit in this clone"],
  });
  const december = [
    line("2026-12-30T10:00:00.000Z", "1.1", "maps", "intended"),
    line("2026-12-30T10:05:00.000Z", "1.1", "maps", "done", 990),
    line("2026-12-31T10:00:00.000Z", "2.1", "maps", "intended"),
    line("2026-12-31T10:05:00.000Z", "2.1", "maps", "failed", 700),
    line("2026-12-31T11:00:00.000Z", "3.1", "maps", "intended"),
    line("2026-12-31T23:59:00.000Z", "4.1", "cleanup", "intended"),
  ];
  const january = [line("2027-01-01T00:09:00.000Z", "4.1", "cleanup", "done", 3500)];
  const files = {
    "audit/2026-12.jsonl": december.join(""),
    "audit/2027-01.jsonl": january.join(""),
  };
  record(cwd, files);
  expectExact({
    label:
      "700 reported, 1000 for a run that never reported, 3500 of a run that ended in the next month",
    args,
    cwd,
    exit: 0,
    out: [
      "tokens on 2026-12-31 (UTC)",
      "maps: limit 3000, used 1700, left 800 (the common day budget has no more)",
      "cleanup: limit 6000, used 3500, left 800 (the common day budget has no more)",
      "signals: limit 6000, used 0, left 800 (the common day budget has no more)",
      "fuzz: limit 6000, used 0, left 800 (the common day budget has no more)",
      "",
    ].join("\n"),
  });
  record(cwd, { ...files, "audit/2027-01.jsonl": `${january.join("")}not a line\n` });
  expectRun({
    label: "a log with an invalid line gives no budget",
    args,
    cwd,
    exit: 1,
    includes: ["audit/2027-01.jsonl: line 2: not JSON"],
  });
}
