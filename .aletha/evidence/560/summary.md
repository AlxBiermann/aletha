## Summary

Two follow-ups folded into one ticket. The Electron lint rule `aletha/no-unsafe-web-preferences` now also checks the `webPreferences` of a child window that a `setWindowOpenHandler` handler allows, and recognises `electron` loaded through a `require` made by `createRequire`. `aletha metrics fetch` gets `--max-calls <n>`: it never sends more than `n` API requests and stops at that point as it already stops at GitHub's rate limit, except that a stop before the jobs calls needs a higher budget to get further, so one fetch can no longer use up the token's hourly limit that other workflows share.

## Changes

- `no-unsafe-web-preferences`: a handler passed to `<x>.setWindowOpenHandler(…)` (an arrow, a function, or a `const` or declaration naming one) that returns `{ action: "allow", overrideBrowserWindowOptions: { webPreferences: { … } } }` gets the same eight checks and the same message as `new BrowserWindow`; a handler that returns `{ action: "deny" }` is not reported.
- `no-unsafe-web-preferences`: `createRequire` imported from `node:module` or `module` makes a `require` that counts like the global one (destructured or not, also called at once); a local function named `require`, a reassigned one, and a `require` of another module are still not reported.
- The Electron fixture `fixtures/eslint-plugin/electron/main.ts` gains one report per new form, `clean.ts` gains the look-alikes; the reference app `fixtures/reference/electron/main.js` still has no report and `.aletha/baseline.json` is unchanged.
- `aletha metrics fetch --max-calls <n>`: the request beyond `n` is not sent. A stop in the jobs calls writes every run (those not reached without jobs), prints `--max-calls <n> reached: <r> runs without jobs; fetch again for their jobs` and exits 0; the next fetch reuses the runs that got jobs. A stop earlier exits 1 and writes only complete days, or nothing, as at the rate limit, and says to run it with a higher `--max-calls`, since the same budget would stop at the same request again.
- The snapshot gets no new field: it marks the stop the way it already marks any incomplete fetch (runs without jobs, a later `since`), and `metrics summary` and `metrics changes` already say what that leaves unmeasured.
- `--max-calls 0`, a negative number, a fraction or text is refused before any request.
- Feature maps `eslint-electron-preset`, `metrics-fetch`, `gate-publish`, `metrics-changes` and `metrics-summary` and the architecture section `docs/architecture/metrics-github-snapshot.md` describe the new behaviour; each feature was driven again.
- `tools/promote.test.mjs` (protected, so this PR waits for the owner's merge): the test that the built plugin bundle "loads nothing" now judges it with the literal spans, as `pnpm promote` itself does; the rule names `createRequire` in string literals, which the span-less call took for a load. A new row pins it: `createRequire` inside a string literal is accepted, a `createRequire(…)` in code is still refused.

## After merge

- The daily `metrics` workflow may pass the option later: in `.github/workflows/metrics.yml`, append `--max-calls 600` to the `metrics fetch` command on line 77, and teach `tools/ci/metrics-fetch.mjs` to read the new budget lines (`--max-calls <n> reached: …` on exit 0, `metrics fetch: --max-calls <n> reached before …` on exit 1). Its rate-limit note "the next run … fetches the rest" holds only for a budget stop in the jobs calls; after a budget stop in the listings the next run with the same budget stops at the same place, so the wrapper must not promise progress there. Both files are protected and Actions has no minutes until 2026-12-01, so this PR changes neither.
- A promote is due so the gate's vendored bundles get both changes: `tools/vendor/eslint-plugin.mjs` (the lint rule) and `tools/vendor/aletha.mjs` (`metrics fetch --max-calls`). This PR does not promote.

## Risks and deviations

- Deviation from the ticket as first written: it asked for the workflow to pass `--max-calls 600` and the CI wrapper to accept the stop (old criterion P5 on `tools/ci/*.test.mjs`). The orchestrator moved both out of this PR; P5 now proves the budget in the client and the command instead. The ticket was rewritten before `start`.
- A budget stop before the jobs (in the PR list, a runs listing or an attempt) is not resumable with the same budget: the days it writes hold runs without jobs, which the next fetch does not reuse. The message says so (`run it with a higher --max-calls`); with 600 calls this happens only when the listings and earlier attempts alone exceed 600.
- The old criterion P3 asked for `--max-calls 3` to exit 0. Against the stub, the fourth call is an attempts call, where a rate limit exits 1 and writes nothing, so P3 now drives `--max-calls 5` (stops in the jobs calls, exit 0) and also checks `--max-calls 3` (exit 1, nothing written).
- `packages/cli/src/github/index.ts` was added to Scope after `start`: it exports the new `CallBudgetSpent`. The budget lives in the shared client (`packages/cli/src/github/client.ts`) so a followed redirect counts too; `gate publish` and `correct fetch` set no budget and behave as before.
- `setWindowOpenHandler` is matched by the method name alone: the receiver (`win.webContents`, an event's `contents`) cannot be traced to `electron` by scope analysis. A non-Electron method of that name returning an allowing object with unsafe `webPreferences` would be reported.
- Not followed (no report): a conditional handler result (`return ok ? allow : deny`), an `action` that is not the literal `"allow"`, and a `createRequire` taken from `require("node:module")`.
- #559 (in flight) also changes the promote guard (`tools/promote*.mjs`, a new `tools/promote-code.mjs`) and `tools/promote.test.mjs`; the two PRs meet in that test file. The orchestrator's batch verification covers them together, and whichever ships second resolves the merge.
- The ticket's Goal said only agent paths change. After `start`, on the orchestrator's decision, the protected `tools/promote.test.mjs` was added to Scope (see Changes), so this PR needs the owner's merge.

## Untested until merge

- No real GitHub API call was made: `--max-calls` was proven against the local stub and stubbed `fetch` only. Its first real use is a run of `metrics fetch` with a token, or the daily workflow once it passes the option.
- The tests and drivers ran on macOS only; the Linux runner (`gate-exec`) runs them again after 2026-12-01.
