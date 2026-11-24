# Harness guard

- **Harness guard.** `tools/hooks/command-guard.mjs` blocks force-pushes, `--no-verify`, pushes to
  `main`, `core.hooksPath` changes (also via `GIT_CONFIG_*`), ruleset, branch-protection, workflow
  and repository-settings changes, `tools/setup/github.mjs --apply` (the owner's step; also behind
  any runner or wrapper, with an expanded argument or under `xargs`), `gh auth token`, `login`,
  `logout`, `switch`, `setup-git` and `refresh` (also after auth's own value options, after
  options before the group as cobra reads them, or with the group or subcommand built at run
  time), assignments of `GH_CONFIG_DIR`, `TRELLIS_REAL_GH` and the
  GitHub token variables (prefix, also `+=`, `env`, `sudo`, `export`/`declare`; #126), and merges
  through `gh pr merge` or the API, also behind shell keywords, `gh` flags and
  `pnpm exec`/`npx`/`xargs`. It also denies running a
  credential helper by hand (`app-token.mjs git-credential` and `git credential fill`, also behind
  other runners, wrappers, `xargs`, case variants and expanded words where they are run), and
  lets `app-token.mjs exec` run only plain `gh api|issue|label|pr|release|repo|run|search|workflow`
  (no `--jq`, no `--` passing flags to git) and `git fetch|ls-remote|push` (no `--upload-pack`,
  `--receive-pack`, `--exec`), without variables, substitutions or expanded option words, with no
  variable assignment but `TRELLIS_APP_CONFIG`, checked by the same rules and never with a word
  naming `GH_TOKEN`: the child holds the token. Hook input it cannot read is denied. The guard is
  advisory: it runs from the working tree, so the agent it guards can edit it, and it sees only the
  command line: not the scripts a command runs (a quoted command handed to `with-copy.mjs` or
  `evidence.mjs run` is data to it; its parser drops quotes, so quoted text with whitespace counts
  as data, except a brace whose members make up a whole helper call or that opens an option word
  under `exec`; a quote-aware parser is #135), not git hooks or config, and not the
  environment (an editor, pager or ssh variable exported earlier still reaches the child of
  `exec`). The real controls are the base-branch CI checks ([Base judges PR](base-judges-pr.md)), the App identity agents act as
  (no Administration permission, never a bypass actor), the `main` ruleset, and
  `tools/setup/github.mjs`, through which only the owner changes that ruleset (#130).
