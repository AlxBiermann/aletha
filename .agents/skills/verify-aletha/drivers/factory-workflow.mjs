// Driver of features/factory-workflow.md: `aletha factory workflow <name>`. Contract: ../SKILL.md.
import { DriveFailure, aletha, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

// The command reads no file.
export const fixtures = [];

const CLI = "npx aletha";
const INSTALL = "npm ci --ignore-scripts";
const APP = ["--app-id-var", "FACTORY_APP_ID", "--app-key-secret", "FACTORY_APP_KEY"];
const args = (name, ...more) => ["factory", "workflow", name, "--cli", CLI, ...more];

/** What must hold for every rendering. */
function checkSafety(name, more, cwd) {
  const { code, out } = aletha(args(name, "--install", INSTALL, ...more), cwd);
  const problems = [];
  if (code !== 0) problems.push(`exit ${code}`);
  if (/pull_request|head\.sha/.test(out)) problems.push("it refers to a pull request's code");
  const uses = out.split("\n").filter((line) => / uses:/.test(line));
  if (!uses.every((line) => /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line))) {
    problems.push("an action that is not pinned");
  }
  const tokens = out.split("GITHUB_TOKEN: ").length - 1;
  if (tokens !== 1) problems.push(`the token is in ${tokens} steps`);
  if (more.length > 0 && /^ {6}[a-z-]+: write$/m.test(out)) {
    problems.push("the job's own token can write although the App's does the work");
  }
  console.log(
    `## ${name}${more.length > 0 ? " with an App" : ""}: one token place, pinned actions`,
  );
  if (problems.length > 0) throw new DriveFailure(`${name}: ${problems.join("; ")}`);
  console.log("ok\n");
}

export default function drive() {
  const cwd = makeTempDir();
  expectRun({
    label: "prints the workflow that merges",
    args: args("merge", "--install", INSTALL),
    cwd,
    exit: 0,
    includes: [
      "    workflows: [aletha]\n    types: [requested, completed]\n",
      "          ref: ${{ github.event.repository.default_branch }}\n",
      `        run: ${CLI} factory merge --github "$RUNNER_TEMP/aletha-metrics/github.json" --workflow-token\n`,
    ],
  });
  expectRun({
    label: "prints the workflow that watches the level, with the team's own App",
    args: args("watch", ...APP),
    cwd,
    exit: 0,
    includes: [
      "    workflows: [aletha-metrics, aletha-factory-revert]\n",
      "          client-id: ${{ vars.FACTORY_APP_ID }}\n",
      "          GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n",
    ],
  });
  expectRun({
    label: "prints the post-merge workflow with what the app needs",
    args: args("revert", "--app-install", "npm ci && npx playwright install chromium"),
    cwd,
    exit: 0,
    includes: [
      "    timeout-minutes: 6\n    permissions:\n      # the checkout of the default branch\n      contents: read\n    steps:\n",
      "        run: npm ci && npx playwright install chromium\n",
      `        run: ${CLI} factory smoke --results "$RUNNER_TEMP/aletha-smoke.json"\n`,
      "      queue: max\n",
    ],
  });
  for (const name of ["merge", "watch", "revert"]) {
    checkSafety(name, [], cwd);
    checkSafety(name, APP, cwd);
  }
  expectExact({
    label: "an expression in --cli and an App named by half are refused",
    args: ["factory", "workflow", "merge", "--cli", "x ${{ y }}", "--app-id-var", "ID"],
    cwd,
    exit: 1,
    out: "factory workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\nfactory workflow: app: needs both the variable with its client ID and the secret with its key\n",
  });
  expectRun({
    label: "an automation without a workflow of its own is refused",
    args: args("maps"),
    cwd,
    exit: 1,
    includes: ["one of merge, watch, revert"],
  });
}
