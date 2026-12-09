# Chore playbook

For docs, skills, and tooling without behavior change.

1. Keep proof criteria and capture a run for each, for example
   `node tools/evidence.mjs run P1 "<claim>" -- pnpm gate --only skills`.
2. Give each skill one job; move detail into its `references/`.
3. A change that lowers the ratchet baseline (`.aletha/baseline.json`) reads
   `references/refactoring.md` first and appends the recipe it used there.
