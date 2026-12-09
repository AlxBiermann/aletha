import { ISOLATIONS } from "@aletha/core";
import type { Isolation } from "@aletha/core";
import { Command, Option } from "commander";
import { EvidenceFailure } from "../evidence/index.ts";
import { checkReceiptOf } from "./check.ts";

/** Runs `receipt check`; a refusal (git, policy, judge) is printed and exits 1. */
function exitCodeOf(minIsolation: Isolation): number {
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
