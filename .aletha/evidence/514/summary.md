## Summary

Two `aletha verify drive` runs of the same feature from two folders could share one browser and close it under each other. The runner named the session `<skill name>-<feature>`, and Playwright keeps one session per name for each Playwright install. Reproduced with two copies of the fixture skill `verify-ok` driven from this checkout at overlapping times: the second run's `open` closed the first run's browser, and the first run failed with `session "verify-ok-counter" is not open`. Two checkouts with their own `node_modules` do not share sessions, but across checkouts the `verify-drive` driver's `playwright cli list --all` check saw the other checkout's session. The runner now names the session `<skill name>-<feature>-<8 hex>` from the real paths of the skill and the root, and the driver's check looks only at its own session.

## Changes

- `aletha verify drive` names its browser session `<skill name>-<feature>-<8 hex>`. The hex comes from the real paths of the skill folder and the root, so the name stays the same for one skill and root and differs for any other folder. `ctx.session` passes the name to the driver, and the runner closes that session at the end. The output directory `.aletha/.cache/drive/<session>/` follows the name.
- `aletha drive web … --session <name>` is unchanged: a name given by hand means exactly that name.
- The `verify-drive` driver reads each run's session name from its transcript and checks for it with plain `playwright cli list`, which lists only this checkout's sessions. It used `list --all`, which lists every checkout's sessions.
- The `verify-drive` driver has the reproduction as a step. Two copies drive `counter` at once: the first opens its page and waits on a file, the second drives to its end, then the first goes on. Both must pass under different session names.
- Two tests in `run.test.ts` check the name. It is the same on each run of one skill and root, it differs when only the root or only the skill folder differs, and the runner closes the session under that name.
- The `verify-drive` feature map and `docs/architecture/verify-skill.md` describe the new name, the Playwright keying behind it, and what happens to sessions and directories of the old name. The generator template's `references/web.md`, and the `verify-install` map sentence about it, give generated skills the new name. `docs/architecture/reference-fixtures.md` no longer asks to drive the Next.js and Electron reference skills one fixture at a time.

## After merge

none

## Risks and deviations

- Red before green: P1 was first captured before the fix with `--expect-exit 1`. The second copy printed `drive web: closed stale session "verify-ok-counter" before opening`, and then the first copy failed with `drive web: session "verify-ok-counter" is not open`. The stored P1 is the green capture after the fix. Before filing the ticket, the same race ran outside the repo with scripts under `/tmp/aletha-race/`. With the second run's CLI in a `with-copy.mjs` copy (its own `node_modules`), both runs passed. So #373 was right that Playwright keeps sessions per checkout. The failure on 2026-11-26 needed both runs to use one Playwright install, or the driver's `list --all` check.
- Old names are left alone on purpose. The new code never closes a session of the old name `<skill name>-<feature>` that an earlier runner left behind (a run ended by a signal), because a session opened by hand could have the same name. Such a session ends with Playwright's 15-minute idle timeout, which `open` writes into every session's config. An old output directory `.aletha/.cache/drive/<skill name>-<feature>/` stays in the ignored cache folder until someone removes it.
- Transcripts now show session names that depend on the checkout (for example `verify-ok-counter-0497f66c`), so they differ between machines and folders. Proofs match these names with `[0-9a-f]{8}`.
- With the hex, a fixture's session name is 26 characters. For normal names Playwright's socket path `<tmp>/pw-<user hash>/cli/<16 hex>-<session>.sock` stays under the macOS limit of 104 bytes. For longer paths Playwright falls back to a hashed name by itself.
- The vendored bundle `tools/vendor/aletha.mjs` keeps the old naming until the next `pnpm promote`, which this ticket does not do. Until then `node tools/vendor/aletha.mjs verify drive` still has the shared-session race. The repo's proofs and drivers use `packages/cli/src/bin.ts`.
- The committed generated skills `fixtures/verify-generated/*/verify-reference-app/SKILL.md` still give the drive folder as `.aletha/.cache/drive/verify-reference-app-<feature>/`. They are generator output that must not be edited by hand. #506, #507 and #508 regenerate them, but #506 is already in progress and may have generated its skill from the template before this fix. The drives are not affected, because the drivers use `ctx.session`.
- After `start`, three files the review asked for were added to the Scope: the template's `references/web.md`, the `verify-install` map and `docs/architecture/reference-fixtures.md`. The ticket's `## Scope` was edited to list them.

## Untested until merge

- The browser proofs P1, P2 and P4 and the tests ran only on macOS. The Linux runner has not run the two-copies step (`fs.watch` on a temp folder from inside the skill's driver) or the plain `playwright cli list`.
