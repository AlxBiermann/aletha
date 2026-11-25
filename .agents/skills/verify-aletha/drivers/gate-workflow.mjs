// Driver of features/gate-workflow.md: `aletha gate workflow`. Contract: ../SKILL.md.
import { expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

// The command reads no file: its inputs are the two options.
export const fixtures = [];

const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const GATE = `        run: ${CLI} gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"\n`;
const PUBLISH = `        run: ${CLI} gate publish --results "$RUNNER_TEMP/aletha-gate.json" --sha "$HEAD_SHA"\n`;
const TOKEN = "        env:\n          GITHUB_TOKEN: ${{ github.token }}\n";
const INSTALL_BASE = `        working-directory: base\n        run: ${INSTALL}\n`;
const INSTALL_PR = `        working-directory: pr\n        run: ${INSTALL}\n`;

export default function drive() {
  const dir = makeTempDir();
  expectRun({
    label: "prints the workflow for this repo's CLI and install command",
    args: ["gate", "workflow", "--cli", CLI, "--install", INSTALL],
    cwd: dir,
    exit: 0,
    includes: [
      "name: aletha\n\non:\n  pull_request:\n\npermissions:\n  contents: read\n",
      "    permissions:\n      contents: read\n      checks: write\n    steps:\n",
      INSTALL_BASE,
      INSTALL_PR,
      GATE,
      TOKEN,
      PUBLISH,
    ],
  });
  expectRun({
    label: "without --install the file has the two command lines and no install step",
    args: ["gate", "workflow", "--cli", CLI],
    cwd: dir,
    exit: 0,
    includes: [
      `      - name: Gate, static phase\n        working-directory: base\n${GATE}`,
      PUBLISH,
    ],
  });
  expectExact({
    label: "an Actions expression in --cli is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs ${{ github.token }}"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\n",
  });
  expectExact({
    label: "a blank --install is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs", "--install", " "],
    cwd: dir,
    exit: 1,
    out: "gate workflow: install: must not be blank\n",
  });
  expectExact({
    label: "a line break in --cli is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs\n      - run: id"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: cli: must hold printable ASCII only, found \\u000a\n",
  });
  expectRun({
    label: "--cli has no default",
    args: ["gate", "workflow", "--install", INSTALL],
    cwd: dir,
    exit: 1,
    includes: ["error: required option '--cli <command line>' not specified\n"],
  });
}
