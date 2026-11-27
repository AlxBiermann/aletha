---
covers:
  - ".agents/skills/verify-aletha/scripts/drive.mjs"
last_verified: 2026-11-26
status: verified
---

# drive.mjs cleanup

## Sub-features

- Removes this script's leftover `aletha-verify-*` directories in `os.tmpdir()`: one whose owner
  marker `.aletha-verify-pid` names a PID that no longer runs, and one without a valid marker
  (missing, or not `^[1-9][0-9]*$`) that is older than one hour.
- Keeps a directory whose marker names a running PID: a drive in progress, and a `with-copy.mjs`
  copy while its command runs (`with-copy.mjs` makes its copy with `makeTempDir`, so the marker
  holds the PID of the `with-copy.mjs` process). Age alone never removes a marked directory.
- Keeps every directory of an `aletha verify doctor|drive` run, that is one holding the process
  record `.aletha-verify-processes.json` or its `.next`, whatever its marker and age: only
  `aletha verify cleanup` stops the run's process groups and closes its browser session from that
  record, then removes the directory. While the run's owner runs, the directory counts as in use;
  once it is gone, as kept for `aletha verify cleanup`.
- Keeps, the same way, a directory without a record that holds a folder a record names (the
  run's skill or its session folder): the fixture copy a killed drive left, whose owner is gone
  too. `aletha verify cleanup --skill <dir> --root <dir>` needs that copy to find the run; once it
  has removed the run's directory, the next `cleanup` removes the copy.
- A record directory without a valid marker (a run killed between writing its record and its
  marker, so it recorded no process) is kept too, and `aletha verify cleanup` never removes it:
  remove it by hand.
- Only real directories named `aletha-verify-*` directly in `os.tmpdir()` and owned by the user
  are candidates: a symlink is never followed or removed, a file or another user's directory is
  never touched, nothing outside `os.tmpdir()` is ever looked at. The output directories under
  the ignored `.aletha/.cache/drive/` (written by `aletha drive web`, named after the session, with
  or without the hex suffix of #514) are no candidates; remove an old one by hand with
  `rm -r .aletha/.cache/drive/<name>`.
- Prints `removed <name>` for each directory it removed, then
  `cleanup: removed <n> temp dir(s), kept <m> in use, kept <k> of aletha verify runs`, with
  `; run aletha verify cleanup` appended when `k` is not 0. `--dry-run` prints `would remove <name>`
  and `cleanup --dry-run: would remove …` and removes nothing. Any other argument exits 1 with the
  usage.
- The rule is two pure functions exported from `drive.mjs`: `isLeftover` (one directory) and
  `cleanupPlan` (a listing), tested in `scripts/drive.test.mjs`.

## How to get to it (user POV)

From the repository root, after a killed drive or proof:
`node .agents/skills/verify-aletha/scripts/drive.mjs cleanup --dry-run` to see what would go,
then `node .agents/skills/verify-aletha/scripts/drive.mjs cleanup`. When its last line names
`aletha verify cleanup`, run `node packages/cli/src/bin.ts verify cleanup --skill <dir> --root <dir>`
for that skill too, then `drive.mjs cleanup` once more for the copies it kept. The two commands
may run in either order: neither removes what the other needs.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-cleanup`. It makes a scratch temp
dir and points `TMPDIR` at it for every command. In it: a directory whose owner is gone, an
unmarked one and one with the marker `not-a-pid` both two hours old, a directory marked with the
driver's own running PID, a young unmarked one, a dead-owner directory holding only
`.aletha-verify-processes.json.next`, a symlink `aletha-verify-link` to a dead-owner directory
outside the scratch dir, a file `aletha-verify-file`, a dead-owner directory without the prefix,
and a dead-owner directory `aletha-verify-own-copy` holding copies of
`fixtures/verify-skill/verify-ok` (its driver replaced by one that never settles) and
`fixtures/verify-skill/app`. From that copy it starts `aletha verify drive counter`, kills it with
SIGKILL once the driver runs, and checks that the run's server group still runs. It asserts the
exact output of `cleanup --force` (exit 1 with the usage), of `cleanup --dry-run` (the three
leftovers, nothing removed) and of `cleanup` (the same three removed,
`kept 2 in use, kept 3 of aletha verify runs; run aletha verify cleanup`: the run's directory, its
copy and the `.next` directory), that everything else is still there including the run's process
record and the symlink's target, that `aletha verify cleanup` run in the copy then stops the
server's group and removes the run's directory, and that the next `cleanup` removes the copy.
Whatever fails, `aletha verify cleanup` runs once more at the end, and the server's group, read
from the run's record before any cleanup, is killed by its group id if it still runs (the
`drive.mjs cleanup` of `main` before #74 ignores `--force`, removes the run's directory and copy,
and fails the first assertion).

## Gotchas

- The prefix `aletha-verify-` is shared by three writers: `drive.mjs`'s `makeTempDir`, the
  product's runner (marker plus record, the record written first) and scratch directories of the
  CLI's own tests (`aletha-verify-run-test-*` and others, unmarked). An unmarked directory is
  ambiguous; the one-hour rule removes it, and it holds no record, so no process is stranded.
- A PID the system gave to another process since keeps its leftover in use; remove that one by
  hand.
- Never run `cleanup` against the real temp dir to test it: other runs' directories are there.
  The driver works only in its scratch `TMPDIR`.
