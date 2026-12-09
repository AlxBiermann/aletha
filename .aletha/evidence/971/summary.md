## Summary

The `drive-web` driver could fail a drive at random with `Chromium wrote no DevToolsActivePort` although Chromium was up. Its attach part waited for that file with `fs.watch` after one check, and on macOS the watcher starts listening a moment after `watch()` returns, so a file Chromium wrote in that gap fired no event. The wait now checks again on every event and every 50 ms until the same 10 s abort, so it cannot miss the file. For a user of the CLI nothing changes; only the driver and its feature map change.

## Changes

- `devToolsPort` in the `drive-web` driver checks for the port on every `fs.watch` event and on a 50 ms poll until its 10 s abort; the poll stops when the wait ends. It still reads the port from `DevToolsActivePort`, not from Chromium's stderr: Playwright's `launchPersistentContext` does not hand the driver Chromium's stderr.
- The port counts as written only once its line ends with a newline, so a poll that reads the file while Chromium writes it cannot take a cut-off port.
- The `drive-web` feature map describes the new wait, and the feature was driven again.

## After merge

none

## Risks and deviations

- P1 has no rejecting case: one drive rarely hits the gap, so it passed before the fix too. It shows the drive still works end to end; the evidence for the fix is the reproduction below, run by hand on macOS.
- Reproduction, on this Mac: a script runs the driver's own `devToolsPort` (cut from the driver file) on a fresh directory and writes `DevToolsActivePort` right after the wait began, the moment Chromium could. 40 copies ran at once next to 20 `yes > /dev/null` processes. Before the fix (`origin/main`'s driver) 22 of 120 copies failed with `Chromium wrote no DevToolsActivePort` (11, 3 and 8 of 40 per round). After it, 0 of 320 (8 rounds of 40). The script removes its directory when it ends.
- To run it again, save the two files below and run `bash loop.sh <driver file> 40 20`, with `<driver file>` the absolute path of `.agents/skills/verify-aletha/drivers/drive-web.mjs` in a checkout of `origin/main` before this PR or of this branch. `repro.mjs`, next to `loop.sh` in `/tmp/rv971/`:

  ```js
  import { existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
  import { tmpdir } from "node:os";
  import { join } from "node:path";
  class DriveFailure extends Error {}
  const src = readFileSync(process.argv[2], "utf8");
  const start = src.indexOf("async function devToolsPort");
  const body = src.slice(start, src.indexOf("\n}\n", start) + 2);
  const devToolsPort = new Function("join", "existsSync", "readFileSync", "watch", "DriveFailure",
    `${body}; return devToolsPort;`)(join, existsSync, readFileSync, watch, DriveFailure);
  const profile = mkdtempSync(join(tmpdir(), "dtp-"));
  const waiting = devToolsPort(profile);
  writeFileSync(join(profile, "DevToolsActivePort"), "4321\n/devtools/browser/x\n");
  try {
    const port = await waiting;
    console.log(port === "4321" ? "ok" : `wrong port: ${port}`);
    if (port !== "4321") process.exitCode = 1;
  } catch (e) {
    console.log("miss:", e.message);
    process.exitCode = 1;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
  ```

  `loop.sh`:

  ```sh
  file=$1; par=$2; burn=$3
  pids=(); for i in $(seq $burn); do yes > /dev/null & pids+=($!); done
  trap 'kill ${pids[@]} 2>/dev/null' EXIT
  runs=(); for p in $(seq $par); do node /tmp/rv971/repro.mjs "$file" > /dev/null 2>&1 & runs+=($!); done
  pass=0; fail=0; for j in ${runs[@]}; do if wait $j; then pass=$((pass+1)); else fail=$((fail+1)); fi; done
  echo "TOTAL pass=$pass fail=$fail"
  ```

- No retry of the drive and no longer abort: the wait keeps its 10 s limit.

## Untested until merge

- The reproduction ran only on macOS. CI runs P1 again on Linux, where `fs.watch` uses inotify; the poll does not depend on either.
