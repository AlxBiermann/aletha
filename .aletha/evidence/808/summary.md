## Summary

Aletha's own rules (no comments, no flake workarounds, no imperative timers) now exist for Python
as ast-grep rules inside the `aletha` package, and this PR settles the layout every later language
copies. Each rule mirrors its ESLint counterpart with Python's own fix, every pattern has a passing
and a rejecting case, and the pinned ast-grep's SARIF log is shown to pass the ratchet's reader.
The message contract (every message names its fix) moves from the ESLint plugin to `@aletha/core`
so both kinds of rule are held to it. Nothing runs the rules yet: `aletha rules` is the next
ticket.

## Changes

- New rules in `packages/cli/src/rules/ast-grep/rules/python/`: `python/no-comments`,
  `python/no-imperative-timers`, `python/no-flake-workarounds/skipped` and
  `python/no-flake-workarounds/retried`, all `severity: warning`, with `sgconfig.yml` holding only
  `ruleDirs: [rules]`.
- ast-grep rule tests per rule id in `packages/cli/src/rules/rule-tests/python/`, and
  `packages/cli/src/rules/rules.test.ts`, which runs them, shows a reported `valid` case fails,
  scans `fixtures/rules/python/` to SARIF through `parseSarifResults` (ids `ast-grep/python/…`,
  nothing reported in `allowed.py`) and holds every message to `messageFindings`.
- Aliased imports are followed: `import time as t`, `from time import sleep as s`,
  `from time import *`, `import pytest as pt`, `from pytest import mark as m`,
  `from unittest import skipIf as when`, `from flaky import flaky as retry`.
- `packages/eslint-plugin/src/message-contract.ts` moves to `packages/core/src/message-contract.ts`
  (exported from `@aletha/core`, with `messageFindings(id, messages)`); the plugin test imports it
  from there.
- `docs/architecture/stack-packs.md` records the layout, ids, severity, the measured SARIF facts,
  and a "Rules per language" table with the Python row, including what the rules cannot see.

## After merge

none

## Risks and deviations

- `tools/gate/checks/dead-code.json` was added to the ticket's Scope: the deleted plugin file had a
  `support` entry whose glob would match no file, which the dead-code check refuses. It is a
  protected path, so this PR waits for a human merge.
- Beyond the ticket's list, `python/no-flake-workarounds/skipped` also reports
  `unittest.skipUnless(False, …)` (the counterpart of the ESLint rule's `runIf(false)`),
  `self.skipTest(…)` and `raise unittest.SkipTest` outside an `if`, `pytest.mark.xfail(run=False)`,
  and an `if True:` around `pytest.skip`. `pytest.mark.xfail` that runs the test is allowed, as the
  ESLint rule allows `test.fails`.
- Out of ast-grep's reach and stated in the docs table: blank lines before a shebang or encoding
  line, a sleep function stored in a variable or reached through `__import__`, a skip condition
  that is always true but not the literal `True`, and `--reruns` in `pytest.ini`/`tox.ini`.
- ast-grep utilities take no arguments, so the import-following checks are written out per module
  and name; `no-flake-workarounds.yml` is long for that reason.
- The Angular, Electron, React and Vue preset maps still say the plugin's `message-contract.ts`
  belongs to feature `eslint-node-preset`; that map now covers the core file. Their wording is not
  in this ticket's Scope.

## Untested until merge

none
