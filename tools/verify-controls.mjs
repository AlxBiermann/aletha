// Would a generated driver reject the defect it claims to cover? (#1091)
//
//   node tools/verify-controls.mjs [--case <id>]    drive each app unchanged and with one planted
//                                                   fault, in temp copies
//   node tools/verify-controls.mjs --capture        the same for all; keeps the result in
//                                                   fixtures/verify-controls/records.json
//   node tools/verify-controls.mjs --check-records  judge that file against the current apps,
//                                                   faults and skills; no install, no browser
//
// Exits 0 only when every fault was detected. docs/architecture/verify-skill.md says what that
// proves and what a run needs.
import { ROOT, raise, runForwarding } from "./lib/sh.mjs";
import { controlsCommand } from "./verify-controls/command.mjs";
import { Interrupted } from "./verify-controls/pair.mjs";

try {
  process.exitCode = await controlsCommand(process.argv.slice(2), {
    root: ROOT,
    exec: runForwarding,
    log: (line) => console.log(line),
  });
} catch (error) {
  if (error instanceof Interrupted) raise(error.signal);
  else {
    console.error(`verify-controls: ${error.message}`);
    process.exitCode = 1;
  }
}
