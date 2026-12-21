// The two evidence jobs of the pull-request workflow (V-5; docs/architecture/gate-workflow.md):
// `evidence` runs the ticket's proofs again without a token and uploads their page,
// `evidence-link` links that page from the pull request and never sees the pull request's tree.
import { EVIDENCE_PAGE_DAYS } from "./evidence-comment.ts";
import {
  BASE_CHECKOUT,
  NODE_STEP,
  PR_CHECKOUT,
  UPLOAD,
  checkout,
  envBlock,
  installStep,
  yamlScalar,
} from "./gate-workflow-steps.ts";
import type { ToolchainSteps } from "./gate-workflow-steps.ts";

/** The command lines the job runs, as `renderGateWorkflow` takes them. */
interface EvidenceJobOptions {
  readonly cli: string;
  readonly install: string | undefined;
  readonly browsers: string | undefined;
}

/** The lines of a `bash` script as a step's `run:` block. */
function script(lines: readonly string[]): string[] {
  return ["        shell: bash", "        run: |", ...lines.map((line) => `          ${line}`)];
}

/** Runs the proofs again; red unless its last line says that all passed or that there is no ticket. */
function rerunScript(cli: string): string[] {
  return [
    "set -o pipefail",
    `${cli} evidence rerun --check 2>&1 | tee "$RUNNER_TEMP/aletha-proofs.txt"`,
    'last=$(tail -n 1 "$RUNNER_TEMP/aletha-proofs.txt")',
    "line='^evidence: ([1-9][0-9]* proofs pass, 0 fail|not on a ticket branch \\(.+\\), nothing to re-run)$'",
    'if ! [[ "$last" =~ $line ]]; then',
    '  echo "::error::evidence rerun --check ended without its result line"',
    "  exit 1",
    "fi",
  ];
}

/** Builds the page and names its copy in `$RUNNER_TEMP`; red on any end but its three known ones. */
function pageScript(cli: string): string[] {
  return [
    "code=0",
    `${cli} evidence page > "$RUNNER_TEMP/aletha-page.txt" 2>&1 || code=$?`,
    'cat "$RUNNER_TEMP/aletha-page.txt"',
    'last=$(tail -n 1 "$RUNNER_TEMP/aletha-page.txt")',
    "page='^page: (\\.aletha/\\.cache/evidence/[0-9]+/(evidence-[0-9]+)\\.html)$'",
    'if [ "$code" -eq 0 ] && [[ "$last" =~ $page ]]; then',
    '  name="${BASH_REMATCH[2]}-$GITHUB_RUN_ATTEMPT.html"',
    '  cp "${BASH_REMATCH[1]}" "$RUNNER_TEMP/$name"',
    '  echo "name=$name" >> "$GITHUB_OUTPUT"',
    'elif [ "$code" -eq 0 ] && [[ "$last" == "page: none ("*")" ]]; then',
    '  echo "no registered media: nothing to upload"',
    'elif [ "$code" -eq 1 ] && [[ "$last" == "evidence page: not on a ticket branch ("* ]]; then',
    '  echo "not a ticket branch: nothing to upload"',
    "else",
    '  echo "::error::evidence page exited $code without a page, its no-media line or its no-ticket line"',
    "  exit 1",
    "fi",
  ];
}

/**
 * The job that runs the proofs of the pull request's ticket again on a clean checkout and uploads
 * their page: `contents: read` and no token in any step it writes, since proofs are code of the
 * pull request. It runs the CLI in `pr/`. Fail closed: green only on the count line of
 * `evidence rerun --check` with no failure or its line for a branch without a ticket, and on a
 * page, no registered media, or such a branch. No name here is `aletha/evidence`: that is the
 * check run `publish` creates, and a job of that name would report on it too.
 */
export function evidenceJob(
  { cli, install, browsers }: EvidenceJobOptions,
  toolchain: ToolchainSteps,
): string[] {
  return [
    "  # Runs the proof commands of the pull request, so its token cannot write and no step this",
    "  # file writes is handed it.",
    "  evidence:",
    "    name: aletha/proofs",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 20",
    "    permissions:",
    "      contents: read",
    "    # Read by `evidence-link`; empty when nothing was uploaded.",
    "    outputs:",
    "      page-url: ${{ steps.upload.outputs.artifact-url }}",
    "    steps:",
    ...PR_CHECKOUT,
    ...NODE_STEP,
    ...toolchain.setups,
    ...installStep(install, "pr"),
    ...toolchain.installs,
    ...(browsers === undefined
      ? []
      : [
          "      - name: Install the browser for the proofs",
          "        working-directory: pr",
          `        run: ${yamlScalar(browsers)}`,
        ]),
    "      - name: Run the proofs again",
    "        working-directory: pr",
    ...envBlock(toolchain.gateEnv),
    ...script(rerunScript(cli.trim())),
    "      # One HTML file per attempt, so a re-run never links an earlier attempt's page.",
    "      - name: Build the evidence page",
    "        id: page",
    "        working-directory: pr",
    ...script(pageScript(cli.trim())),
    "      # Unzipped, so GitHub serves the HTML itself: one click from the comment.",
    "      - name: Upload the evidence page",
    "        id: upload",
    "        if: steps.page.outputs.name != ''",
    `        uses: ${UPLOAD}`,
    "        with:",
    "          name: ${{ steps.page.outputs.name }}",
    "          path: ${{ runner.temp }}/${{ steps.page.outputs.name }}",
    "          archive: false",
    "          overwrite: true",
    `          retention-days: ${String(EVIDENCE_PAGE_DAYS)}`,
    "          if-no-files-found: error",
    "",
  ];
}

/** The job that may comment: the default branch's CLI on the page's URL, checked by the command. */
export function evidenceLinkJob(cli: string, install: string | undefined): string[] {
  return [
    "  # Holds `pull-requests: write`, so it never checks out or installs the pull request. After",
    "  # red proofs too: an older comment must not keep linking the page of another head. None on a",
    "  # pull request from a fork, whose token cannot comment.",
    "  evidence-link:",
    "    name: aletha/evidence-link",
    "    needs: evidence",
    "    if: ${{ !cancelled() && github.event.pull_request.head.repo.full_name == github.repository }}",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 5",
    "    permissions:",
    "      contents: read",
    "      pull-requests: write",
    "    steps:",
    ...checkout("Check out the default branch into base/", BASE_CHECKOUT),
    ...NODE_STEP,
    ...installStep(install, "base"),
    "      # The only `run:` step with the token. The URL comes from a job that ran the pull request's",
    "      # code: the command refuses any but an artifact of this run.",
    "      - name: Link the evidence page",
    "        working-directory: base",
    "        env:",
    "          GITHUB_TOKEN: ${{ github.token }}",
    "          HEAD_SHA: ${{ github.event.pull_request.head.sha }}",
    "          PAGE_URL: ${{ needs.evidence.outputs.page-url }}",
    "          PR_NUMBER: ${{ github.event.pull_request.number }}",
    `        run: ${yamlScalar(`${cli} evidence comment --page-url "$PAGE_URL" --sha "$HEAD_SHA" --pr "$PR_NUMBER"`)}`,
  ];
}
