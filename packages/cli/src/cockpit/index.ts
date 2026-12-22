import {
  DEFAULT_API_URL,
  GITHUB_SNAPSHOT_PATH,
  OPEN_SNAPSHOT_PATH,
  SAMPLES_PATH,
  SAMPLE_OUTCOMES,
} from "@aletha/core";
import { Command, Option } from "commander";
import { runOpenFetch } from "./fetch.ts";
import type { OpenFetchOptions } from "./fetch.ts";
import { runPage } from "./page.ts";
import type { PageOptions } from "./page.ts";
import { QUEUE_FORMATS, runQueue } from "./queue.ts";
import type { QueueOptions } from "./queue.ts";
import { runReview } from "./review.ts";
import type { ReviewOptions } from "./review.ts";
import { DEFAULT_SAMPLE_SIZE, DEFAULT_SAMPLE_WINDOW, runRecord, runSample } from "./sample.ts";
import type { RecordOptions, SampleOptions } from "./sample.ts";
import { runServe } from "./serve.ts";
import type { ServeOptions } from "./serve.ts";

const OPEN_HELP = `snapshot of \`cockpit fetch\` (default: ${OPEN_SNAPSHOT_PATH} at the repository root)`;
const ON_HELP = "the day to judge, in UTC (default: today)";
const MEDIA_HELP =
  "a checkout that ran the proofs: shows the media of the head it has checked out (repeatable; this checkout is always asked)";
const REF_HELP = "branch, tag or commit whose first-parent history to read";

const collect = (folder: string, all: readonly string[]) => [...all, folder];

/** `aletha cockpit fetch [--repo] [--out] [--api-url] [--max-calls]`. */
function fetchCommand(): Command {
  return new Command("fetch")
    .description(
      "write a snapshot of the open pull requests from the GitHub API (token: GITHUB_TOKEN or GH_TOKEN): metadata, checks and the evidence record, no diff, body, comment or login; the only cockpit command that goes online",
    )
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote's)")
    .option("--out <file>", `snapshot file (default: ${OPEN_SNAPSHOT_PATH} at the repository root)`)
    .option(
      "--api-url <url>",
      "REST API base URL (GitHub Enterprise Server: https://<host>/api/v3)",
      DEFAULT_API_URL,
    )
    .option(
      "--max-calls <n>",
      "send at most n API requests (≥ 1); the next one stops the fetch and nothing is written",
    )
    .action(async (options: OpenFetchOptions) => {
      process.exitCode = await runOpenFetch(options);
    });
}

/** `aletha cockpit queue [--open] [--on] [--format text|json]`. */
function queueCommand(): Command {
  return new Command("queue")
    .description(
      "the open pull requests that wait for a person: why, what their evidence shows and whether it is enough for a judgement; offline",
    )
    .option("--open <file>", OPEN_HELP)
    .option("--on <YYYY-MM-DD>", ON_HELP)
    .addOption(
      new Option("--format <format>", "output format").choices(QUEUE_FORMATS).default("text"),
    )
    .action((options: QueueOptions) => {
      process.exitCode = runQueue(options);
    });
}

/** The options that decide a day's draw, on `command`. */
function withDraw(command: Command): Command {
  return command
    .option("--on <YYYY-MM-DD>", "the day of the draw, in UTC (default: today)")
    .option("--size <n>", "changes in the sample", DEFAULT_SAMPLE_SIZE)
    .option(
      "--window <days>",
      "whole days before the draw whose merges count",
      DEFAULT_SAMPLE_WINDOW,
    )
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` with the approvals (default: ${GITHUB_SNAPSHOT_PATH} at the repository root)`,
    )
    .option("--ref <ref>", REF_HELP, "main");
}

/** `aletha cockpit sample [--status]` and `aletha cockpit sample record <commit>`. */
function sampleCommand(): Command {
  const sample = withDraw(
    new Command("sample").description(
      "draw merged changes nobody approved for a second look: by chance, the same for everyone on one day; writes nothing",
    ),
  )
    .option("--status", "print how many are drawn, reviewed and open, and the share with a finding")
    .enablePositionalOptions()
    .action((options: SampleOptions) => {
      process.exitCode = runSample(options);
    });
  sample.addCommand(
    withDraw(
      new Command("record").description(
        `append the outcome of a drawn change to ${SAMPLES_PATH}, once; a finding prints the line that queues it as a correction`,
      ),
    )
      .argument("<commit>", "a commit of the day's sample, in full or its first 7 or more digits")
      .addOption(
        new Option("--outcome <outcome>", "what the second look found")
          .choices(SAMPLE_OUTCOMES)
          .makeOptionMandatory(),
      )
      .option("--note <sentence>", "what is wrong, for a finding")
      .action((commit: string, options: RecordOptions) => {
        process.exitCode = runRecord(commit, options);
      }),
  );
  return sample;
}

/** `aletha cockpit page --out <file> [--github] [--on] [--ref]`. */
function pageCommand(): Command {
  return new Command("page")
    .description(
      "write the overview as one HTML file: the levels with their criteria as `aletha level` judges them, and the numbers of `metrics summary` over 30 days; offline",
    )
    .requiredOption("--out <file>", "the HTML file to write")
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` (e.g. ${GITHUB_SNAPSHOT_PATH}): fills what git cannot say`,
    )
    .option("--on <YYYY-MM-DD>", ON_HELP)
    .option("--ref <ref>", REF_HELP, "main")
    .action((options: PageOptions) => {
      process.exitCode = runPage(options);
    });
}

/** `aletha cockpit review --out <folder> [--open] [--media <checkout>]…`. */
function reviewCommand(): Command {
  return new Command("review")
    .description(
      "write the review queue and one evidence view per waiting pull request as HTML files: criteria, proofs, media and the second agent's review, never the diff; offline, approves nothing",
    )
    .requiredOption("--out <folder>", "the folder for queue.html and pull-<n>.html")
    .option("--open <file>", OPEN_HELP)
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` for the merged samples (default: ${GITHUB_SNAPSHOT_PATH} at the repository root)`,
    )
    .option("--on <YYYY-MM-DD>", ON_HELP)
    .option("--media <checkout>", MEDIA_HELP, collect, [])
    .action((options: ReviewOptions) => {
      process.exitCode = runReview(options);
    });
}

/** `aletha cockpit serve [--port] [--api-url] [--media <checkout>]…`. */
function serveCommand(): Command {
  return new Command("serve")
    .description(
      "serve the overview, the queue and the evidence views on 127.0.0.1 for the one browser that opens the printed address, until Ctrl-C; approving and requesting changes there sends one review for the head shown, with your own token (GITHUB_TOKEN or GH_TOKEN)",
    )
    .option("--port <n>", "port on 127.0.0.1, 1024 to 65535 (default: a free one)")
    .option(
      "--api-url <url>",
      "REST API base URL (GitHub Enterprise Server: https://<host>/api/v3)",
      DEFAULT_API_URL,
    )
    .option("--media <checkout>", MEDIA_HELP, collect, [])
    .action(async (options: ServeOptions) => {
      process.exitCode = await runServe(options);
    });
}

/** `aletha cockpit fetch|queue|sample|page|review|serve` (K-1, K-3). */
export function cockpitCommand(): Command {
  return new Command("cockpit")
    .description(
      "what a reviewer needs: the pull requests that wait and their evidence, a sample of merged changes, and the level with its numbers",
    )
    .enablePositionalOptions()
    .addCommand(fetchCommand())
    .addCommand(queueCommand())
    .addCommand(sampleCommand())
    .addCommand(pageCommand())
    .addCommand(reviewCommand())
    .addCommand(serveCommand());
}
