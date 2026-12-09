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
  `python/no-flake-workarounds/retried`, all `severity: warning`. `sgconfig.yml` holds
  `ruleDirs: [rules]` and `utilDirs: [utils]`: the checks that follow imports are shared utility
  rules in `packages/cli/src/rules/ast-grep/utils/python/`, one file per module and name.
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
- The issue's Goal was edited in review: `sgconfig.yml` also holds `utilDirs: [utils]` (new Scope
  line `packages/cli/src/rules/ast-grep/utils/python/*.yml`), and the rules report more than the
  first list. `python/no-comments` reports a string statement after other code (a string used as
  a comment); docstrings stay allowed. `python/no-imperative-timers` reports `trio.sleep` and
  `anyio.sleep` like `asyncio.sleep`. `python/no-flake-workarounds/skipped` reports
  `pytest.mark.xfail` unless it has `strict=True` and no `run=False`, since pytest's default
  `strict=False` passes a failing and a passing run alike, and `pytest.xfail(…)` outside an `if`.
- Beyond the ticket's first list, `python/no-flake-workarounds/skipped` also reports
  `unittest.skipUnless(False, …)` (the counterpart of the ESLint rule's `runIf(false)`),
  `self.skipTest(…)` and `raise unittest.SkipTest` outside an `if`, and an `if True:` around
  `pytest.skip`.
- Out of ast-grep's reach and stated in the docs table: blank lines before a shebang or encoding
  line, a sleep function stored in a variable or reached through `getattr` or `__import__`, a skip
  condition that is always true but not the literal `True`, a project-wide `xfail_strict = true`,
  and `--reruns` in `pytest.ini`/`tox.ini`.
- The Angular, Electron, React and Vue preset maps still say the plugin's `message-contract.ts`
  belongs to feature `eslint-node-preset`; that map now covers the core file. Their wording is not
  in this ticket's Scope.

## Untested until merge

none
