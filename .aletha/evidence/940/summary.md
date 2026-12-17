## Summary

`aletha init --local` now sets up the same ESLint guardrails as a tracked setup without changing the repository. Follow the first printed step to install the linter in the local folder and record existing violations. The gate and edit hook then report new violations with the rule's suggested fix.

## Changes

- For repositories with `package.json` and lintable sources, the local folder gets `eslint.config.ratchet.mjs` with presets for the detected stack. Init keeps an existing file and installs nothing.
- Until a baseline exists, init prints `npm install --prefix` with the local path and packages, then the command to create the baseline from the work tree.
- The new `ratchet` check fails if the local install is missing. Run the printed baseline command without `--init` after fixing violations to lower the counts.
- Each run uses its own temporary report in the local folder and ignores the repository's `eslint-suppressions.json`. The edit check judges only the edited source files.

## After merge

none

## Risks and deviations

The local baseline is not in git, so `--base` cannot detect a manual increase. Init keeps an existing gate file: to upgrade an older setup or add the check after the first source file, move the local `.aletha/gate.json` aside, rerun `aletha init --local` with the original options and restore any custom checks in the new file.

## Untested until merge

The tests link this checkout's ESLint, plugin and TypeScript parser into the local folder instead of downloading packages from npm.
