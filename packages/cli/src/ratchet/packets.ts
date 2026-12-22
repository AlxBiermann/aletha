import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  GATE_CONFIG_PATH,
  PACKET_LIMITS,
  packetTask,
  packetText,
  parseGateConfig,
  workPackets,
} from "@aletha/core";
import type { PacketContext, WorkPacket } from "@aletha/core";
import { Command, InvalidArgumentError, Option } from "commander";
import { MetricsFailure, readHotspots } from "../metrics/index.ts";
import { ownRuleFixes } from "../rules/index.ts";
import { DEFAULT_BASELINE_PATH, git } from "./base.ts";
import { RatchetFailure, errorText, parseBaselineText } from "./failure.ts";

const COMMAND = "ratchet packets";
const FORMATS = ["text", "json", "tasks"] as const;

interface PacketsOptions {
  readonly maxViolations: number;
  readonly maxFiles: number;
  readonly format: (typeof FORMATS)[number];
  readonly out?: string;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function positive(value: string): number {
  if (/^[1-9]\d{0,8}$/.test(value)) return Number(value);
  throw new InvalidArgumentError("a whole number, at least 1");
}

function readBaseline() {
  let text: string;
  try {
    text = readFileSync(DEFAULT_BASELINE_PATH, "utf8");
  } catch (error) {
    throw new RatchetFailure([
      `${COMMAND}: cannot read ${DEFAULT_BASELINE_PATH}: ${errorText(error)}`,
      "fix: run it in the repository's root; the `ratchet` row of the gate names the command that creates the first baseline",
    ]);
  }
  return parseBaselineText(text, `${COMMAND}: ${DEFAULT_BASELINE_PATH} is invalid`);
}

/** The changes per file of the last 30 days up to `HEAD`; null, with the reason noted, without a history. */
function hotspotChanges(notes: string[]): ReadonlyMap<string, number> | null {
  try {
    const { result } = readHotspots({ ref: "HEAD", window: "30" }, process.cwd(), {
      reviews: false,
    });
    return new Map(result.rows.map(({ path, changes }) => [path, changes]));
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    notes.push(`${COMMAND}: ordered by violations alone: ${error.lines[0] ?? "no history"}`);
    return null;
  }
}

/** The files git would commit; none outside a repository, where no test is looked up. */
function repoFiles(): string[] {
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"]);
  return listed.ok ? [...new Set(listed.stdout.split("\0"))].filter((path) => path !== "") : [];
}

/** The command that lowers the baseline, as a fix of the gate `aletha init` wrote quotes it. */
const LOWER = /`([^`]* ratchet update (?!--init)[^`]*)`/;

/**
 * The command lines a task names: those of the gate's ratchet row when its fix quotes the update
 * command, else the plain CLI with the report left to fill in.
 */
function commandLines(): Pick<PacketContext, "lower" | "cli"> {
  const plain = { lower: "aletha ratchet update --eslint-json <report>", cli: "aletha" };
  if (!existsSync(GATE_CONFIG_PATH)) return plain;
  let fixes: string[];
  try {
    const { checks } = parseGateConfig(JSON.parse(readFileSync(GATE_CONFIG_PATH, "utf8")));
    fixes = checks.flatMap(({ fix }) => fix ?? []);
  } catch (error) {
    throw new RatchetFailure([
      `${COMMAND}: ${GATE_CONFIG_PATH} cannot be read: ${errorText(error).split("\n")[0] ?? ""}`,
      "fix: correct it as `aletha gate run` says",
    ]);
  }
  const lower = fixes.map((fix) => LOWER.exec(fix)?.[1]).find((found) => found !== undefined);
  const cli = lower === undefined ? undefined : /(?:^|&& )([^&]+) ratchet update /.exec(lower)?.[1];
  return lower === undefined || cli === undefined ? plain : { lower, cli };
}

/** Writes one task file per packet into `out`; a file there with another text stops the run first. */
function writeTasks(packets: readonly WorkPacket[], out: string): void {
  const context = { ...commandLines(), base: DEFAULT_BASE };
  const files = packets.map((packet) => ({
    path: join(out, `${packet.id}.md`),
    text: packetTask(packet, context),
  }));
  try {
    writeFiles(files, out);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    throw new RatchetFailure([
      `${COMMAND}: cannot write into ${out}: ${errorText(error)}`,
      "fix: name a folder with --out that you may write into",
    ]);
  }
  for (const { path } of files) console.log(path);
}

function writeFiles(
  files: readonly { readonly path: string; readonly text: string }[],
  out: string,
) {
  const missing = files.filter(({ path }) => !existsSync(path));
  const taken = files.filter(
    (file) => !missing.includes(file) && readFileSync(file.path, "utf8") !== file.text,
  );
  if (taken.length > 0) {
    throw new RatchetFailure([
      ...taken.map(({ path }) => `${COMMAND}: ${path} is there with another text`),
      "fix: nothing was written; name an empty folder with --out, or remove these files",
    ]);
  }
  mkdirSync(out, { recursive: true });
  for (const { path, text } of missing) writeFileSync(path, text, { flag: "wx" });
}

function packetsJson(packets: readonly WorkPacket[], options: PacketsOptions): string {
  const { maxViolations, maxFiles } = options;
  return JSON.stringify({ schema: 1, limits: { maxViolations, maxFiles }, packets }, null, 2);
}

function printPackets(packets: readonly WorkPacket[], options: PacketsOptions): void {
  if (options.format === "json") {
    console.log(packetsJson(packets, options));
    return;
  }
  if (packets.length === 0) {
    console.log(`${COMMAND}: ${DEFAULT_BASELINE_PATH} is empty: nothing is left to fix`);
    return;
  }
  if (options.out !== undefined) {
    writeTasks(packets, options.out);
    return;
  }
  const sum = packets.reduce((total, { violations }) => total + violations, 0);
  console.log(packets.map(packetText).join("\n"));
  console.log(`${COMMAND}: ${String(packets.length)} packet(s), ${String(sum)} violation(s)`);
}

function run(options: PacketsOptions): void {
  const { format, out, maxViolations, maxFiles } = options;
  if ((format === "tasks") !== (out !== undefined)) {
    throw new RatchetFailure([
      `${COMMAND}: --format tasks and --out <dir> go together: the folder the task files are written into`,
    ]);
  }
  const { counts } = readBaseline();
  const notes: string[] = [];
  const packets = workPackets({
    counts,
    limits: { maxViolations, maxFiles },
    sha256,
    changes: counts.size === 0 ? null : hotspotChanges(notes),
    repoFiles: counts.size === 0 ? [] : repoFiles(),
    fixes: ownRuleFixes(),
  });
  for (const note of notes) console.error(note);
  printPackets(packets, options);
}

/**
 * `aletha ratchet packets [--max-violations <n>] [--max-files <n>] [--format text|json|tasks]
 * [--out <dir>]`: the baseline as work packets; changes neither the baseline nor a source file.
 */
export function packetsCommand(): Command {
  return new Command("packets")
    .description(
      `cut ${DEFAULT_BASELINE_PATH} into disjoint work packets for agents, the most changed files first: files of one folder with their rules, counts, fixes and tests; changes neither the baseline nor a source file`,
    )
    .option(
      "--max-violations <n>",
      "violations in one packet; a file with more is a packet of its own",
      positive,
      PACKET_LIMITS.maxViolations,
    )
    .option("--max-files <n>", "files in one packet", positive, PACKET_LIMITS.maxFiles)
    .addOption(
      new Option("--format <format>", "tasks: one file per packet for `aletha task new`")
        .choices(FORMATS)
        .default("text"),
    )
    .option("--out <dir>", "with --format tasks: the folder the files are written into")
    .action((options: PacketsOptions) => {
      try {
        run(options);
      } catch (error) {
        if (!(error instanceof RatchetFailure)) throw error;
        for (const line of error.lines) console.error(line);
        process.exitCode = 1;
      }
    });
}
