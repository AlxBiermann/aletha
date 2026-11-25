## Summary

`aletha init` now sets a repository up end to end (PRD J1): it detects stack, package manager, harnesses and CI, plans every file, and writes the generator skill, the stop hooks, the first policy, the first gate with the guardrails in baseline mode, the gate workflow (only on GitHub Actions), a short `AGENTS.md` and the cache line in `.gitignore`. Nothing that exists is overwritten: hook files are merged, valid files are kept, and one refusal anywhere means nothing is written at all. The command ends with the next steps as real commands. It is proven on copies of the three reference fixtures, where the product's own readers accept every written file. This PR merges without the owner: it changes only `packages/`, `fixtures/init/`, `docs/` and the `verify-aletha` driver and maps.

## Changes

- `aletha init` with `--root`, `--harness`, `--repo` and `--cli` prints the five detection lines, one line per path (`created:`, `updated:` or `kept:`), the counts, and `next:` with numbered steps.
- All or nothing: every path is planned first; each problem is printed as `init:` with the path, the problem and its fix, then `init: nothing was written`, exit 1.
- Existing files: a stop-hook file is merged; a policy or gate config the product's reader accepts is kept, one it refuses stops the run; the ratchet config, the corrections file, the workflow and an `AGENTS.md` are kept; for a foreign `AGENTS.md` the text to add is printed.
- Writes stay below the root: a symlink in place of a folder or a file on a planned path is refused, new files and the link are created exclusively, existing files are opened without following a link.
- `.claude/skills` becomes a link to `../.agents/skills` only for Claude Code; Cursor, Codex and omp read `.agents/skills` themselves (recorded with sources in `docs/architecture/init.md`).
- A second run changes nothing (`init: 0 created, 0 updated`, everything kept); a later run with one more harness adds only that harness's file.
- New driver and feature map `init` for the `verify-aletha` skill; `docs/architecture/init.md` describes the flow, every path with its rule for an existing file, and what is left to the user.

## After merge

none

## Risks and deviations

- Scope and criterion P10 were tightened before `start`: the code lives in `packages/cli/src/init/setup/` (not directly in `packages/cli/src/init/`), so the Scope does not overlap #488, and P10 runs the tests of that folder.
- One file was added to the Scope after `start`: `packages/core/src/init-hooks.ts` (#462). The CLI bundle now contains `planStopHook`, whose omp module text had a line that reads as an import of `@oh-my-pi/pi-coding-agent`; the promote guard (`tools/promote.test.mjs`) took it for a module the bundle loads and the pre-push gate was red. The package name is now put into that text by value; the written omp file is byte for byte the same. The first `ship` stopped there before the push.
- Deviation from the ticket's "an existing one is kept as it is": an existing `.aletha/policy.json` or `.aletha/gate.json` that is not JSON or that `parsePolicy` or `parseGateConfig` refuses stops the run instead of being kept (agreed with the orchestrator); a valid one is kept byte for byte. A `.claude/skills` that is a link to anywhere else, or a file, is refused; a real folder is kept and named in the next steps, as the ticket says.
- No `--dry-run` flag: the ticket has none. The report is the plan; every path is planned before the first write.
- The repository name is required only when the policy file has to be written, so a later run on a set-up repository needs no `--repo`.
- The remote is read with `git config --local --get remote.origin.url`, not with the ticket's `git remote get-url origin`: a rewrite in the user's git config (`url.BASE.insteadOf`) does not apply, so an origin that is a GitHub URL only through such a rewrite needs `--repo`. With several URLs for `origin` the last one is taken. The URL is parsed by core's `githubRepo`, which `correct` and `metrics` already use.
- Not in the ticket, found by the review and fixed: `init detect --root` kept working only after a change to how the subcommand reads the flag, since `init` now has a `--root` of its own; a file `init` may not read is a refusal line, not a stack trace; an existing `verify-*` folder is named in the next steps only when its name is a skill name.
- The three feature maps the ticket lists for a new `last_verified` already carried today's date; each got one sentence instead, because `gate:map-drift` wants the map changed with the file it covers.
- A write that fails halfway (disk full, a path changed between planning and writing) is not rolled back: the run reports what it wrote and stops; running again completes it. Only the last path segment is protected at write time; a folder of the path replaced by a link between planning and writing would be followed.
- A `--cli` holding a backtick is accepted and would break the code spans in the written `AGENTS.md`.
- What `aletha level` sees after `init`: a policy, a gate config and stop hooks, but no baseline, no verify skill with a recorded run and no evidence, so the lowest level. Reading the repository's files for the level is #485 and #486, not this PR.
- Seen while driving, not changed here: the red `ratchet` row of a repository without ESLint prints a line `undefined` before pnpm's error in the gate report (`aletha gate run`, the planned `ratchet` row of #464).

## Untested until merge

- The written `.github/workflows/aletha.yml` has never run on GitHub Actions for an adopting repository; here it is only compared byte for byte with the output of `aletha gate workflow`.
- The written hook files are driven only for Claude Code through the shell; no real Claude Code, Cursor, Codex or omp session has loaded a file `init` wrote.
- `init` from the vendored bundle or from an installed package: the bundle carries no template (#30), so the run stops at the generator skill with the refusal of `verify install`; no test runs that.
- The driver and the tests ran on macOS only; `O_NOFOLLOW` (`ELOOP`) and the exclusive create (`EEXIST`) are asserted by error code and are untested on the Linux runner.
