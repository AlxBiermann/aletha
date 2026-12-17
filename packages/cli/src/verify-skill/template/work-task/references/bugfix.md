# Bugfix playbook

1. Before editing, reproduce the reported failure through the public interface. Capture the
   exact input and the wrong result in a focused regression test or a repeatable command.
2. Trace the first incorrect decision and fix it there. Check a neighbouring valid case so
   the fix does not reject working input.
3. Run the same reproduction after the fix. Capture the corrected behaviour with
   `aletha evidence run <id> "<claim>" -- <command>`. For an input that should be refused,
   use `--expect-exit` and `--expect-output` before `--` to prove the specific refusal.
4. If this mistake has happened before, record its class during reflection in `work-task`.
