// The ticket tools' command line, `node tools/ticket.mjs <command> …`: each command lives in
// `tools/ticket/commands/`; this file dispatches and prints usage errors and refusals.
import { actorFor } from "./ticket/actor.mjs";
import { UsageError, commandContext } from "./ticket/cli.mjs";
import { cmdAnswers } from "./ticket/commands/answers.mjs";
import { cmdBlock } from "./ticket/commands/block.mjs";
import { cmdCoverage } from "./ticket/commands/coverage.mjs";
import { cmdLint } from "./ticket/commands/lint.mjs";
import { cmdMigrateLabels } from "./ticket/commands/migrate-labels.mjs";
import { cmdNew } from "./ticket/commands/new.mjs";
import { cmdNext } from "./ticket/commands/next.mjs";
import { cmdShip } from "./ticket/commands/ship.mjs";
import { cmdStart } from "./ticket/commands/start.mjs";
import { Refusal, useActor } from "./ticket/github.mjs";
import { KEEP_CURRENT_USAGE } from "./ticket/keep-current.mjs";
import { keepCurrentCommand } from "./ticket/keep-current-run.mjs";

const USAGE = `usage:
  node tools/ticket.mjs lint <N>
  node tools/ticket.mjs new <file.md> [--status Backlog|Ready] [--priority P0|P1|P2]
                                      [--size XS|S|M|L|XL] [--milestone <name>] [--label a,b]
  node tools/ticket.mjs next
  node tools/ticket.mjs start <N> [--worktree] [--allow-overlap "<reason>"]
  node tools/ticket.mjs coverage [--root <dir>]
  node tools/ticket.mjs ship [--criteria-changed "<reason>"]
  node tools/ticket.mjs block <N> "<question>"
  node tools/ticket.mjs answers <N>
  ${KEEP_CURRENT_USAGE}
  node tools/ticket.mjs migrate-labels [--from <board-export.json>] [--apply]`;

const COMMANDS = {
  lint: cmdLint,
  new: cmdNew,
  next: cmdNext,
  start: cmdStart,
  coverage: cmdCoverage,
  ship: cmdShip,
  block: cmdBlock,
  answers: cmdAnswers,
  "keep-current": keepCurrentCommand,
  "migrate-labels": cmdMigrateLabels,
};

function main(argv) {
  const [name, ...args] = argv;
  const command = Object.hasOwn(COMMANDS, name ?? "") ? COMMANDS[name] : undefined;
  if (!command) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  const ctx = commandContext(name);
  useActor(() => actorFor(ctx.identity));
  const failed = (error) => {
    if (error instanceof UsageError) {
      process.stderr.write(`ticket ${name}: ${error.message}\n${USAGE}\n`);
      return 1;
    }
    if (error instanceof Refusal) {
      process.stderr.write(`ticket ${name}: ${error.message}\nnext: ${error.next}\n`);
      return 1;
    }
    throw error;
  };
  // A command returns nothing (exit 0), or, like keep-current's update loop, a promise of its
  // exit code.
  const exitCode = (result) => (typeof result === "number" ? result : 0);
  try {
    const result = command(args, ctx);
    return result instanceof Promise ? result.then(exitCode, failed) : 0;
  } catch (error) {
    return failed(error);
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
