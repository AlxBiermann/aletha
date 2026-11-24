// `ticket.mjs migrate-labels [--from <board-export.json>] [--apply]`: the label tracker's migration.
import { resolve } from "node:path";
import { UsageError, parseArgs, say } from "../cli.mjs";
import { migrateLabels } from "../tracker/migrate.mjs";

export function cmdMigrateLabels(args, ctx) {
  const apply = args.includes("--apply");
  const { positional, flags } = parseArgs(
    args.filter((arg) => arg !== "--apply"),
    ["from"],
  );
  if (positional.length) {
    throw new UsageError("migrate-labels takes only --from <board-export.json> and --apply");
  }
  const from = flags.from === undefined ? undefined : resolve(process.cwd(), flags.from);
  migrateLabels({ policy: ctx.policy, from, apply, say });
}
