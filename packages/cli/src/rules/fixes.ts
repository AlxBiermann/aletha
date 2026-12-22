import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { RULES_DIR } from "./run.ts";

/** What ast-grep's SARIF log names itself, which starts each of its rule ids in a baseline. */
const TOOL = "ast-grep";
/** A rule document's id, and its message as the folded block every rule file writes it in. */
const RULE = /^id: (\S+)$[^]*?^message: >-\n((?: {2}.*\n)+)/m;

/**
 * The fix text of each of Aletha's own rules, by its rule id in the baseline
 * (`ast-grep/go/no-comments`), read from the rule files; empty where the CLI carries none (the
 * bundle under `tools/vendor/`).
 */
export function ownRuleFixes(rulesDir: string = RULES_DIR): ReadonlyMap<string, string> {
  const folder = join(rulesDir, "rules");
  if (!existsSync(folder)) return new Map();
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".yml"))
    .sort();
  const documents = files.flatMap((path) =>
    readFileSync(join(folder, path), "utf8").split(/^---$/m),
  );
  return new Map(
    documents.flatMap((text): [string, string][] => {
      const [, id, message = ""] = RULE.exec(text) ?? [];
      const fix = message.replace(/\s+/g, " ").trim().split(". Fix: ")[1];
      return id === undefined || fix === undefined ? [] : [[`${TOOL}/${id}`, fix]];
    }),
  );
}
