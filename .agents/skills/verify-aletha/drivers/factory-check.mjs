// Driver of features/factory-check.md: `aletha factory check`. Contract: ../SKILL.md.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, expectExact, makeTempDir } from "../scripts/drive.mjs";

const VALID = "factory/automations/valid.json";
const INVALID = "factory/automations/invalid.json";
export const fixtures = [VALID, INVALID];

const FILE = ".aletha/automations.json";
const args = ["factory", "check"];

export default function drive() {
  const cwd = makeTempDir();
  mkdirSync(join(cwd, ".aletha"));
  const names = ["merge", "watch", "revert", "maps", "cleanup", "signals", "fuzz"];
  expectExact({
    label: "without a file every automation is off",
    args,
    cwd,
    exit: 0,
    out: `no ${FILE}: every automation is off\n${names.map((name) => `${name}: off\n`).join("")}`,
  });
  copyFileSync(join(FIXTURES, VALID), join(cwd, FILE));
  expectExact({
    label: "a valid file: what is on, its budget, and that nothing runs it yet",
    args,
    cwd,
    exit: 0,
    out: [
      "merge: on, at most 2000 tokens a run and 6000 a day",
      "merge: nothing runs it: no .github/workflows/aletha-factory-merge.yml (print it with aletha factory workflow merge)",
      "watch: off",
      "revert: off",
      "maps: on, at most 1000 tokens a run and 3000 a day",
      "cleanup: on, at most 2000 tokens a run and 6000 a day",
      "signals: off",
      "fuzz: off",
      "",
    ].join("\n"),
  });
  const paused = { ...JSON.parse(readFileSync(join(cwd, FILE), "utf8")), paused: true };
  writeFileSync(join(cwd, "paused.json"), JSON.stringify(paused));
  expectExact({
    label: "one switch pauses everything that is on",
    args: [...args, "paused.json"],
    cwd,
    exit: 0,
    out: "merge: paused\nwatch: off\nrevert: off\nmaps: paused\ncleanup: paused\nsignals: off\nfuzz: off\n",
  });
  copyFileSync(join(FIXTURES, INVALID), join(cwd, FILE));
  expectExact({
    label: "an invalid file is a refusal naming each key, never off",
    args,
    cwd,
    exit: 1,
    out: [
      `automations invalid: ${FILE}`,
      '  agent.command: expected an argument list such as ["claude", "-p"], one argument per entry, never a shell line',
      "  automations.deploy: unknown key",
      "",
    ].join("\n"),
  });
  const raised = JSON.parse(readFileSync(join(cwd, FILE), "utf8"));
  raised.agent.command = ["claude", "-p"];
  delete raised.automations.deploy;
  writeFileSync(join(cwd, FILE), JSON.stringify(raised));
  expectExact({
    label: "an automation cannot raise the common budget",
    args,
    cwd,
    exit: 1,
    out: `automations invalid: ${FILE}\n  automations.maps.budget.perRunTokens: must not raise the common budget of 2000\n`,
  });
  expectExact({
    label: "a named file that is not there is a refusal, not off",
    args: [...args, "automation.json"],
    cwd,
    exit: 1,
    out: "factory check: no file automation.json\n",
  });
}
