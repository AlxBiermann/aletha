// Not a gate check: CI job `protected-paths` and `tools/ticket.mjs ship` use it to decide whether a
// change needs a human merge.
// CLI: node tools/gate/checks/protected-paths.mjs --files-from <file>  (one path per line)
import { readFileSync } from "node:fs";
import { firstMatch } from "../../lib/glob.mjs";
import { loadPolicy } from "../../lib/policy.mjs";

/** Files that match `policy.protectedPaths`, each with the first matching pattern. */
export function protectedFiles(files, policy) {
  const hits = [];
  for (const file of files) {
    const pattern = firstMatch(file, policy.protectedPaths);
    if (pattern !== null) hits.push({ file, pattern });
  }
  return hits;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const index = args.indexOf("--files-from");
  const listFile = index === -1 ? undefined : args[index + 1];
  if (listFile === undefined || args.length !== 2) {
    console.error("usage: node tools/gate/checks/protected-paths.mjs --files-from <file>");
    process.exit(1);
  }
  try {
    const files = readFileSync(listFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const hits = protectedFiles(files, loadPolicy());
    if (hits.length === 0) {
      console.log(`no protected paths touched (${files.length} files checked)`);
    } else {
      console.log("protected paths touched; this change needs a human merge:");
      for (const { file, pattern } of hits) console.log(`${file} ← ${pattern}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`protected-paths: ${error.message}`);
    process.exitCode = 1;
  }
}
