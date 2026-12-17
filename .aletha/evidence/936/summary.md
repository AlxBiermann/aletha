## Summary

Run `aletha init --local` to give an agent instructions for turning a requirement into Ready tasks and verifying each task on its own branch. The two skills live next to `create-verification-skill` in the local folder, not in the work tree. Run the same command in an existing local setup to add missing skills without replacing edited folders.

## Changes

- `groom-task` shows how to write a task, order dependencies and specify both successful and rejected cases.
- `work-task` guides one task from `aletha task start` to the `verified:` result of `aletha task done`, with separate feature, bugfix and chore playbooks.
- `aletha init --local` reports each new or kept skill. A file or link where a skill folder belongs stops setup before it writes anything.
- A test checks commands in the templates, their references and the user-level `aletha-local` pointer against the CLI.

## After merge

none

## Risks and deviations

I corrected the scope of #936 to include the installer calls in setup and update, the matching manifest and refusal test, and their documentation and feature maps. The proof criteria are unchanged. Tracked `aletha init`, `aletha update` and `aletha verify install` still install only the generator. An existing skill folder is kept as a whole, so a missing file inside it is not restored.

The existing tracker does not clear a blocked requirement's question when it stays in Backlog. After answering, ask the agent to resume grooming by number rather than relying on `aletha task next`. Changing the tracker's status rules is outside #936.

## Untested until merge

none
