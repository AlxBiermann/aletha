# Chore playbook

For maintenance that should not change behaviour.

1. Name what must stay the same. Keep the change narrow and check the affected caller or
   example, not just the edited file.
2. For a skill, keep one job in `SKILL.md` and move detail into `references/`. For docs,
   try the instructions from the reader's starting point.
3. Capture every criterion. For example, to check the skills in the local folder, run
   `aletha evidence run P1 "Local skills pass lint" -- aletha skills lint` and check that
   the reported count includes the skills you meant to lint.
