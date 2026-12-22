## Summary

A repository set up by `aletha init` can now block a pull request. With 0.1.0 its three required
checks came out `neutral`, which GitHub's documentation counts as passed; now every group has a row,
and a group without one fails. CI also judges and re-runs the ticket's proofs and links their page.
Cursor and Codex get feedback per edit, `init` installs a `correct` skill and a pull-request
template, a long green session is asked once to reflect, `verify doctor` ends after 30 seconds, and
Codex sessions count in the token cost.

## Changes

- #1200: static rows carry their group; an empty group is `failure` with the row to add, never `neutral`. `init` names missing groups of a kept config and lists `aletha/judge` among the required checks.
- #1201, #1202: `evidence` row in the gate; `judge` checks out the head under its branch name. New jobs `aletha/proofs` (no token) and `aletha/evidence-link` (default branch's CLI, may only comment), `evidence comment`, `gate workflow --browsers`.
- #1203, #1205: `.github/pull_request_template.md` and the skill `correct`, both kept by `init` and followed by `update`; a template or skill of the repository's own stays.
- #1204: `hook edit --harness cursor|codex`, wired by `init` and `init --local`.
- Review: `publish` takes the results by the ID of `judge`'s upload, since the new proofs job runs pull-request code in the same run and could have replaced them by name; no job uses a cache. `update` names every group a kept gate config lacks, and `--check` stays red until it has one.
- #1206: `stop.reflect.afterMinutes` (`init` writes 60): one follow-up per session, only on a green gate. #1207: `verify doctor` defaults to 30 s, `drive` keeps 300 s.
- #1208: Codex session files are read for tokens; Cursor is named as not measured, since it documents no file with counts.
- Scope widened openly to the tests, drivers, maps and helpers these files pull in (listed in the ticket); `gate-workflow.ts` and two test files were split to stay within the size limit.

## After merge

- Repositories set up with 0.1.0 have no record of what it wrote, so `aletha update` keeps their gate config and workflow. It names the missing groups and prints the way out, tried on what the published 0.1.0 writes: move the named files away, run `aletha init`, put own edits back by hand. Until then all three checks fail there. If the workflow pins the CLI version, that pull request is red itself and needs a human merge.
- This repository uses the new rule only after the next `promote`; all three of its groups have rows.

## Risks and deviations

- The reminder's marker is a file per session beside its start record, not a field of the stop state as the ticket said: that state is one file per work tree and other sessions overwrite it.
- `aletha/proofs` runs the pull request's CLI: it catches proofs that fail on a clean checkout, not a pull request that means to deceive. The bundle itself is judged by the default branch's CLI.
- A branch without the policy's prefix has no ticket, so `aletha/evidence` passes on it.
- A test of the gate runner this branch does not touch lost a row's output once under load and did not fail again: #1246.
- Codex calls its session format no stable interface; a file whose counts contradict each other records nothing and says so.
- With Cursor and Claude Code both wired, Cursor can show an edit's findings twice, as it also runs Claude Code's hooks.

## Untested until merge

- No rendered workflow ran on GitHub Actions: the comment, the artifact link and how GitHub treats the check runs rest on its documentation and on stubs.
- No live Cursor or Codex session ran the edit hooks. That Cursor's `Write` names its file in `tool_input.file_path` is inferred from its documentation.
