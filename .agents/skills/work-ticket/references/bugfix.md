# Bugfix playbook

1. Reproduce first, before touching code: a failing test, or
   `node tools/evidence.mjs run <P-id> "<claim>" --expect-exit <n> -- <command>`.
2. Fix the first place the system went wrong. No guard around a symptom.
3. Capture the repro passing.
4. If the bug can recur, record its class with the `correct` skill.
