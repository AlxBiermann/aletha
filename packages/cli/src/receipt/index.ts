import { ISOLATIONS, gitEnv } from "@aletha/core";
import type { Isolation } from "@aletha/core";
import { Command, Option } from "commander";
import { EvidenceFailure } from "../evidence/index.ts";
import { checkReceiptOf } from "./check.ts";

/**
 * Runs `receipt check`; a refusal (git, policy, judge) is printed and exits 1. The command judges
 * the tree at its working directory only: the variables that would point git at another
 * repository, index or work tree (`gitEnv`, inherited from a hook or a harness) leave this
 * process's environment first, so every git call (the branch, the change key, the base ref) sees
 * that tree.
 */
function exitCodeOf(minIsolation: Isolation): number {
  const kept = gitEnv(process.env);
  for (const name of Object.keys(process.env)) {
    if (!(name in kept)) Reflect.deleteProperty(process.env, name);
  }
  try {
    return checkReceiptOf(process.cwd(), process.env, minIsolation);
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    console.error(`receipt check: ${error.message}`);
    return 1;
  }
}

/** `aletha receipt check [--min-isolation <level>]`. */
export function receiptCommand(): Command {
  const receipt = new Command("receipt").description(
    "judge the Delos receipt (.delos/receipts/<N>.json) of a ticket branch against the keys and repo on refs/remotes/origin/main",
  );
  receipt
    .command("check")
    .description(
      "exit 0 when the receipt is current and signed by a key pinned on the base ref, 1 with the first broken rule",
    )
    .addOption(
      new Option("--min-isolation <level>", "the weakest isolation of the run admitted")
        .choices(ISOLATIONS)
        .default("none"),
    )
    .action(({ minIsolation }: { minIsolation: Isolation }) => {
      process.exitCode = exitCodeOf(minIsolation);
    });
  return receipt;
}
