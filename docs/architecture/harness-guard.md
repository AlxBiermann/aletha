# Harness guard

- **Harness guard.** `tools/hooks/command-guard.mjs` blocks force-pushes, `--no-verify`, pushes to
  `main`, `core.hooksPath` changes (also via `GIT_CONFIG_*`), ruleset, branch-protection, workflow
  and repository-settings changes (also `gh api` writes to the repository endpoint
  `repos/<owner>/<repo>` or `repositories/<id>` itself, the API form of `gh repo edit`),
  `tools/setup/github.mjs --apply` (the owner's step; also behind any runner or wrapper, with an
  expanded argument or under `xargs`), `gh auth token`, `login`, `logout`, `switch`, `setup-git`
  and `refresh` (also after auth's own value options, after options before the group as cobra
  reads them, or with the group or subcommand built at run time), `gh auth status --show-token`
  and `gh alias set|import` (an alias may later spell any denied command under a name the guard
  cannot know; both only where the group follows `gh` and its value options), assignments of
  `GH_CONFIG_DIR`, `ALETHA_REAL_GH` and the GitHub token variables (prefix, also `+=`, `env`,
  `sudo`, `export`/`declare`; #126), and merges through `gh pr merge` or the API, also behind
  shell keywords, `gh` flags, `timeout` with its value options (`-s KILL`, `-k 5`), `xargs` with
  its options as GNU and BSD xargs read them (a value at the end of a cluster, `-tn 1`, `-0I x`,
  `--max-args 1`; #134), and the package runners `npx`, `npm exec|x`, `bunx`, `bun x`,
  `pnpm exec|dlx` and `pnpm <program>` (#59). Behind the same wrappers it denies reading issue,
  pull-request and commit comments, reviews and the timeline with `gh`, curl or wget, text from
  anyone (#740): `gh issue|pr view` with `-c`/`--comments`, `gh issue|pr view|list|status` with a
  `--json` field `comments`, `reviews` or `latestReviews`, `gh api`, curl and wget on
  `issues/comments`, `issues/<n>/comments|timeline`, `pulls/comments`,
  `pulls/<n>/comments|reviews`, `repos/<o>/<r>/comments` or `commits/<sha>/comments` (with host,
  leading slash or query), a `gh api` GraphQL call (`graphql`, `/graphql`, with host, GHES's
  `api/graphql`) whose query names `comments`, `reviews` or `timelineItems` or comes from a file
  (`-F query=@file`, `--input`), and a `gh api` endpoint or GraphQL query the shell still expands
  (a variable, a substitution, a brace list), which the guard cannot read. The reason names
  `node tools/ticket.mjs answers <N>`, which prints the code owner's comments only. Writing
  (`gh issue comment`, `gh pr comment`) and reading the ticket (`gh issue view <N> --json body`)
  stay allowed. Other programs that reach the API (a script, another HTTP client) are not seen,
  as everywhere in this guard. The tools' own `gh` calls (`ship`, `answers`) run as child
  processes the guard never sees. It also denies running a credential
  helper by hand (`app-token.mjs git-credential` and `git credential fill`, also behind other
  runners, wrappers, `xargs` and its replace strings (`-I`, `-J`, `-i`, `--replace`, also inside
  git's subcommand word), case variants and expanded words where they are run), and lets
  `app-token.mjs exec` run only plain `gh api|issue|label|pr|release|repo|run|search|workflow` (no
  `--jq`, no `--` passing flags to git) and `git fetch|ls-remote|push` (no `--upload-pack`,
  `--receive-pack`, `--exec`),
  without variables, substitutions or expanded option words, with no variable assignment but
  `ALETHA_APP_CONFIG`, checked by the same rules and never with a word naming `GH_TOKEN`: the child
  holds the token. The command lines other programs hand to a shell are checked like any command:
  `sh -c`, `eval`, the words after `--` of `node tools/evidence.mjs run` and `with-copy.mjs` (one
  word as written, several quoted and joined as `shellJoin` does; #75), and the shell strings of
  the package runners (`npx -c|--call`, `npm exec -c`, `pnpm exec|dlx -c`). The parser lives in
  `tools/hooks/command-guard-parse.mjs`: it reads `&>` and `&>>` as redirections, not separators,
  and keeps next to each word a copy with its quoted characters masked, so the rules that ask what
  the shell still expands (a brace, a glob, a variable) tell `'{a,b}'` from `{a,'b c'}` (#134).
  The rules beyond the parser and the first command tables live in
  `tools/hooks/command-guard-rules.mjs`, the `git` rules (force-push, `--no-verify`, a push to main,
  `core.hooksPath`) in `tools/hooks/command-guard-git.mjs`, and the request rules of `gh`, `curl`
  and `wget` (merges, settings, comment reads, `gh auth`) in `tools/hooks/command-guard-gh.mjs`.
  Hook input it cannot read is denied. The guard is advisory: it runs from the working tree, so the
  agent it guards can edit it, and it sees only the command line: not the scripts a command runs (a
  command line handed to a shell as above excepted), not the expansion of an alias defined before,
  not git hooks or config, and not the environment (an editor, pager or ssh variable exported
  earlier still reaches the child of `exec`). Its parser reads quotes, escapes, comments,
  redirections, heredocs and command substitutions well enough for a guard; it is no full shell
  parser (a named descriptor `{fd}>x` of bash 4.1+ and zsh reads as a word, as bash 3.2 and dash
  read it). The real controls are the base-branch CI checks ([Base judges PR](base-judges-pr.md)),
  the App identity agents act as (no Administration permission, never a bypass actor), the `main`
  ruleset, and `tools/setup/github.mjs`, through which only the owner changes that ruleset (#130).
