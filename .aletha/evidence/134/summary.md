## Summary

The command guard misread three kinds of shell input, so some forbidden commands got through and some harmless ones were blocked. It now reads `&>` and `&>>` as redirections, knows which characters of a word were quoted, and reads `xargs` options the way GNU and BSD xargs do. The parser moved into its own file, `tools/hooks/command-guard-parse.mjs`, split into small functions; the guard's most complex function (`parse`, complexity 33, 124 lines) is gone, and `.aletha/baseline.json` is lowered for the guard file.

## Changes

- `git push &>/dev/null --force origin x` and similar commands are denied: `&>` and `&>>` no longer split a command in two, while `&&` and a lone `&` still separate commands. Only an unquoted number right before `>` or `<` counts as a file descriptor, as bash reads it. A number before `&>`, or one written with quotes or an escape (`'5'`, `''5`, `5""`, `\5`), stays an argument, so `timeout '5'>x git push --force` is now denied (it was allowed on `main`).
- The parser keeps a copy of each word with its quoted characters masked; the App-token rules ask that copy what the shell still expands, instead of treating any word with a space as quoted. Quoted text such as `'{a,b}'`, `'-[a]'` or `query='query($n: Int!) …'` under `app-token.mjs exec` is allowed now; an unquoted brace with a quoted member, such as `node {'/x y/app-token.mjs',git-credential}`, is denied.
- A brace member that names the helper with a space or a nested brace in its path is seen as the helper (`arch -arm64 {node,"/Library/Application Support/…/app-token.mjs",$S,get}` is denied).
- `xargs` options are read as xargs reads them: a value at the end of an option cluster (`-tn 1`, `-0I x`), long options with a value (`--max-args 1`), and the replace strings of `-I`, `-J`, `-i` and `--replace`. The guard now sees the program behind such options (`xargs -tn 1 gh pr merge` is denied) and denies `git` under xargs when its subcommand holds a replace string (`xargs -I q git credentiaq fiqq`).
- The table test has 56 new denied rows and 29 new allowed look-alikes; every existing row is unchanged. `docs/architecture/harness-guard.md` describes the new coverage and the parser's limits.

## After merge

none

## Risks and deviations

- The masked copies are kept in a module-level map in the parser module, keyed by word text and cleared at the start of each `checkCommand` call. A word that appears both quoted and unquoted in one command keeps every character unquoted that any occurrence leaves unquoted. This can only deny more, never less.
- The ticket text was tightened before `start`. Each item was re-checked on `main` at `b58686ce`, and the Scope gained the new parser module, `command-guard-rules.mjs`, `omp-extension.test.mjs` and the architecture doc. The new criteria are P8 (`xargs -tn 1 gh pr merge` is denied) and P9 (the omp adapter test loads the new module).
- The guard is still best effort: it sees only the command line. The ruleset and the CI checks on the base branch remain the hard boundary.
- A `{name}` word right before `>` or `<` stays a word, as on `main`: bash 3.2 (macOS `/bin/bash` and `/bin/sh`) and dash read it as an argument, while bash 4.1+ and zsh read it as a named file descriptor. So `timeout {fd}>x 5 git push --force` is still allowed. Dropping the word would let other forms through that `main` denies (`xargs -E {fd}>/dev/null gh pr merge 1`); judging both readings is left out.
- Still not covered, as on `main` (found in the review): under `xargs`, a replace string in the program word or the helper path (`echo git | xargs -I Q Q credential fill`, `echo gh | xargs -I Q Q pr merge 1`), and an alias filled in by a replace string (`echo 'credential fill' | xargs -I Q git -c alias.x=Q x`). The guard checks replace strings only in git's subcommand. Closing these would deny any `xargs` call whose program or git option comes from its input.

## Untested until merge

- The proofs and tests ran on macOS only. The parser is plain JavaScript with no platform-specific code, but no Linux runner has run P3 or P9 yet.
