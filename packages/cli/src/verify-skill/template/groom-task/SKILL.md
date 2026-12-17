---
name: groom-task
description: Slice a local requirement into Ready tasks. Use when asked to groom, refine or plan a requirement, or when aletha task next says to groom it.
---

# Groom a local requirement

1. Run `aletha task show <N>` in the repository. Read the requirement, the code it touches,
   its callers and tests. Check `aletha task list` for work already filed. If only the human
   can decide something, stop with `aletha task block <N> "<question>"` on the requirement.
   Give the options and your recommendation in the same line.
   Once the human answers, resume grooming by number with `aletha task show <N>`.
   `aletha task next` does not offer a blocked requirement for grooming, and setting its
   status to Backlog does not clear the question.
2. Slice by observable behaviour, not by layer. Each task delivers one behaviour with its
   tests. Order the tasks by dependency so you can name the earlier tasks by number.
3. Write each task as a separate Markdown file outside the work tree and the task store.
   Use a unique title and all five sections, as in this example. Replace the example paths,
   commands and expectations with ones from this repository.

   ```markdown
   # Validate the port before starting the server

   ## Goal

   Reject a port outside 1–65535 before opening a socket.

   ## Proof criteria

   - [ ] **P1** The upper bound is valid: `node bin/check-port.mjs 65535` exits 0.
   - [ ] **P2** `node bin/check-port.mjs 65536` exits 1 and prints `port out of range: 65536`.

   ## Scope

   - `bin/check-port.mjs`
   - `src/port.mjs`
   - `test/port.test.mjs`

   ## Blocked by

   none

   ## Playbook

   feature
   ```

4. Give each criterion a distinct `P` number and one command whose exit code proves the
   behaviour. Name the measured output when exit alone is ambiguous. Include a rejecting case
   for every validator. Target specific tests or a feature drive; never put the gate or the
   whole test suite in a criterion. `aletha task done` runs both.
5. List every path the task may change, including tests, fixtures and docs, one backticked
   repository-relative path or glob per Scope bullet. Use `*` or `?` within a segment and
   `**` only as a whole segment. Under Blocked by write `none` or one line like `#3, #5`.
   Pick one Playbook: `feature`, `bugfix` or `chore`.
6. File each task with `aletha task new <file> --status Ready --parent <N>`, using the
   requirement's number for `<N>`. Fix any refusal in the draft and retry. Use the printed
   child numbers in later tasks' Blocked by lines. Leave the parent in Backlog; finishing
   the last child closes it.
