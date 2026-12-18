import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { UPGRADE_MAX_BYTES, planBaselineUpgrade } from "@aletha/core";
import { Command, InvalidArgumentError } from "commander";
import { RatchetFailure, errorText } from "./failure.ts";
import { upgradeCandidate } from "./upgrade-git.ts";

interface Options {
  base: string;
  before: string;
  static?: string;
  exec?: string;
  reason: string;
}

function once(value: string, previous: string | undefined): string {
  if (previous !== undefined)
    throw new InvalidArgumentError("duplicate option; give each only once");
  return value;
}

/** Never block on a pipe or read beyond the size checked on the open file. */
function readSnapshot(path: string, seen: Set<string>): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > UPGRADE_MAX_BYTES) {
      throw new RatchetFailure([
        `${path}: expected a regular snapshot of at most ${String(UPGRADE_MAX_BYTES)} bytes`,
      ]);
    }
    const id = `${String(stat.dev)}:${String(stat.ino)}`;
    if (seen.has(id)) throw new RatchetFailure([`${path}: use a fresh snapshot for each run`]);
    seen.add(id);
    const buffer = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used !== stat.size) throw new RatchetFailure([`${path}: snapshot changed while reading`]);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used)));
  } finally {
    closeSync(fd);
  }
}

function plan(options: Options, baseline: string): void {
  const { base, from, changes } = upgradeCandidate(options.base, baseline);
  const seen = new Set<string>();
  const before = readSnapshot(options.before, seen);
  const { text, additions } = planBaselineUpgrade(base, before, {
    from,
    reason: options.reason,
    changes,
    static: options.static === undefined ? undefined : readSnapshot(options.static, seen),
    exec: options.exec === undefined ? undefined : readSnapshot(options.exec, seen),
  });
  for (const { file, rule, allowed, current, measurements } of additions) {
    const extra =
      measurements.length === 0 ? "" : `; added measurements: ${measurements.join(", ")}`;
    console.error(
      `${JSON.stringify(file)}: ${JSON.stringify(rule)} ${String(allowed)} → ${String(current)}${extra}`,
    );
  }
  console.error(
    "Proposal only: reproduce every pinned tool run (a clean tool can be omitted from the data) and review all config, pin and manifest script changes before approval.",
  );
  process.stdout.write(text);
}

export function planUpgradeCommand(baseline: string): Command {
  return new Command("plan-upgrade")
    .description(
      "print a config-only upgrade proposal from fresh ratchet update --init snapshots; writes nothing",
    )
    .requiredOption("--base <ref>", "refs/remotes/origin/main in a full, clean checkout", once)
    .requiredOption("--before <file>", "snapshot of every old tool at the base", once)
    .option("--static <file>", "snapshot of every candidate static tool", once)
    .option("--exec <file>", "snapshot of every candidate exec tool", once)
    .requiredOption("--reason <text>", "why the known rule counts must rise", once)
    .action((options: Options) => {
      try {
        plan(options, baseline);
      } catch (error) {
        console.error(`ratchet plan-upgrade: ${errorText(error)}`);
        process.exitCode = 1;
      }
    });
}
