## Summary

Use `initScratchGit` when creating a scratch Git repository in a test. The existing test gate now reports direct `git init` calls so new tests do not reintroduce the race between copying a repository and Git removing its maintenance lock.

## Changes

- Scan the package, tools and verification script tests selected by the Vitest projects. Read them as source text without running them, and fail if any of the three sets is empty.
- Report the file, line and shared helper for direct Git commands, including shell commands, wrapper calls and arrays in command loops. Setting maintenance options by hand does not exempt a call.
- Leave helper calls, `aletha init`, comments, explanatory text and unrelated arguments alone. The examples are data, and the test checks its own file too.

## After merge

none

## Risks and deviations

This is a source check for literal commands and local argument lists, not an interpreter. It cannot determine every command a test constructs at runtime. Without a local wrapper declaration, a call like `git("repo", "init")` is treated as a working directory followed by a command. No user Git settings change.

## Untested until merge

none
