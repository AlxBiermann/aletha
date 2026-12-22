// Driver of features/metrics-workflow.md: `aletha metrics workflow`. Contract: ../SKILL.md.
import { DriveFailure, aletha, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

// The command reads no file.
export const fixtures = [];

const CLI = "npx aletha";
const INSTALL = "npm ci --ignore-scripts";
const COMMAND = ["metrics", "workflow", "--cli", CLI];
const SCRIPTS_ON =
  "metrics workflow: install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the job that holds a token of the repository runs it\n";

const TRIGGERS = 'on:\n  schedule:\n    - cron: "37 5 * * *"\n  workflow_dispatch:\n\n';
const PERMISSIONS =
  "    permissions:\n      contents: read\n      actions: read\n      pull-requests: read\n    steps:\n";
const FETCH = [
  "        env:",
  "          GITHUB_TOKEN: ${{ github.token }}",
  "          SINCE: ${{ steps.dates.outputs.since }}",
  "        shell: bash",
  "        run: |",
  '          snapshot="$RUNNER_TEMP/aletha-metrics/github.json"',
  `          ${CLI} metrics fetch --since "$SINCE" --out "$snapshot" --allow-rate-limit`,
  "",
].join("\n");

/** What must hold for the whole rendering, whatever the inputs. */
function checkSafety(args, cwd) {
  const { code, out } = aletha(args, cwd);
  const problems = [];
  if (code !== 0) problems.push(`exit ${code}`);
  if (out.split("github.token").length !== 2) problems.push("the token is not in one place");
  if (/: *write\b|secrets/.test(out)) problems.push("a write permission or a secret");
  if (/pull_request|push:/.test(out)) problems.push("a trigger besides schedule and by hand");
  const uses = out.split("\n").filter((line) => line.includes("uses:"));
  const pinned = uses.filter((line) => /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line));
  if (uses.length !== 5 || pinned.length !== 5) problems.push("an action that is not pinned");
  console.log("## one token place, nothing that writes, two triggers, five pinned actions");
  if (problems.length > 0) throw new DriveFailure(problems.join("; "));
  console.log("ok\n");
}

export default function drive() {
  const dir = makeTempDir();
  const both = [...COMMAND, "--install", INSTALL];
  expectRun({
    label: "prints the daily run for a repository that installs with npm",
    args: both,
    cwd: dir,
    exit: 0,
    includes: [
      TRIGGERS,
      "    if: github.event_name == 'schedule' || github.ref == format('refs/heads/{0}', github.event.repository.default_branch)\n",
      PERMISSIONS,
      `      - name: Install\n        run: ${INSTALL}\n`,
      FETCH,
      `          ${CLI} metrics changes --ref HEAD "\${github[@]}" --format csv > "$out/changes.csv"\n`,
      "            ${{ runner.temp }}/aletha-metrics/out/summary.csv\n            ${{ runner.temp }}/aletha-metrics/out/summary.json\n            ${{ runner.temp }}/aletha-metrics/out/changes.csv\n",
    ],
  });
  checkSafety(both, dir);
  checkSafety(COMMAND, dir);
  const plain = aletha(COMMAND, dir).out;
  if (plain.includes("- name: Install")) throw new DriveFailure("an install without --install");
  expectExact({
    label: "an Actions expression in --cli and a blank --install are refused",
    args: ["metrics", "workflow", "--cli", "node ${{ github.token }}", "--install", " "],
    cwd: dir,
    exit: 1,
    out: "metrics workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\nmetrics workflow: install: must not be blank\n",
  });
  expectExact({
    label: "an --install that leaves lifecycle scripts on is refused",
    args: [...COMMAND, "--install", "npm ci"],
    cwd: dir,
    exit: 1,
    out: SCRIPTS_ON,
  });
  expectRun({
    label: "--cli has no default",
    args: ["metrics", "workflow"],
    cwd: dir,
    exit: 1,
    includes: ["error: required option '--cli <command line>' not specified\n"],
  });
}
