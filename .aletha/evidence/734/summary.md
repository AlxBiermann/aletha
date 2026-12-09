## Summary

The ticket asked that this repo's own Claude Code and omp sessions record the work tree when they
start, so that the stop hook lets a session that changed nothing stop on a ticket branch (#646).
After merge, a session opened in a ticket's worktree only to read, answer or review is no longer
held by that ticket's red gate; a session that changed any file is gated as before.

## Changes

- New `tools/hooks/start.mjs`: runs `node tools/vendor/aletha.mjs hook start --harness omp` in its
  own checkout with the harness's input unchanged, prints nothing on stdout, and on a missing
  bundle, a failure or a run over 25 s writes one line on stderr; it never blocks a session.
- `.claude/settings.json`: a `SessionStart` hook runs it (timeout 30 s).
- `.omp/hooks/pre/aletha.ts`: the `session_start` and `session_switch` handlers run it with the
  session id (30 s limit) and ignore its result; a subagent session, which omp never stops
  through `session_stop`, records nothing.
- `tools/vendor/aletha.mjs` promoted from `main` (last promote #666), so the gate's CLI gains
  every `packages/` change merged since: `hook start` and the stop rule for an untouched session
  (#752, #756); `aletha init` wiring the start hook (#755), recording its files in
  `.aletha/installed.json` (#753, #759), pinning its own npm release on a root without
  `package.json` (#787) and protecting `uv.toml`/`poetry.toml` (#751); `aletha update --check`
  and `aletha update` (#762, #763) on Core's unified diff (#754), which also moves a pinned
  `npx --yes aletha@<release>` to its own newer release (#792); detection, default check rows,
  protected paths and PR workflow toolchains for Maven, Gradle, Cargo, Python, Composer and Go
  (#696, #698, #718, #719, #721, #722, #723, #725, #726, #727, #728, #729, #746); SARIF input to
  the ratchet (#699, #700), `ratchet update|check --base --admit-from` (#788) and
  `ratchet check --base --admit-new-rules-if-changed` (#794), used by `aletha init`'s ratchet row
  and named in the `AGENTS.md` text it writes (#796, #797); stack `angular` in `aletha init`
  (#858); the PR workflow's gate step running Python tools from the installed environment (#859);
  level signal `ratchet-baseline` (#716); `usage record` counting omp subagent sessions (#771);
  `verify drive` re-emitting artifact lines and `evidence artifacts` refusing paths inside
  `.aletha/evidence/` (#774, #775); and the `drive web` harness change of #672.
- `tools/vendor/eslint-plugin.mjs` re-promoted: it gains #772's rule `no-swallowed-catch` in the
  `node` preset, still `"off"` in `eslint.config.ratchet.js`; the `eslint-plugin-bundle` feature
  map was driven again and its `last_verified` moved to 2026-12-08.
- `AGENTS.md`: the stop-hook rule now applies to a session that changed the work tree, enforced by
  `hook:start` and `hook:stop`; `docs/architecture/self-hosting.md` describes the hook.

## After merge

- Restart open Claude Code and omp sessions in this repo: a session that is already open loaded
  the old hooks and has no start record, so it is gated as before until it ends.
- Mark #768 (promote `no-swallowed-catch`) and #765 (promote usage counting of subagent
  sessions, #771) as superseded and shut them: this PR promotes both. The parent agent does it.

## Risks and deviations

The reworded `AGENTS.md` row is wider than the rule table's first column, so Prettier realigned
every row of the table (padding and the separator row only); a branch that edits another row
(#717) merges with a conflict there.

## Untested until merge

none
