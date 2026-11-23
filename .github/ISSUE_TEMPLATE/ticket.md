---
name: Ticket
about: Agent-workable ticket
---

## Goal

<!-- What exists or behaves differently when this ticket is done, in a few sentences. -->

## Proof criteria

<!-- Observable behaviors, each provable by one command's exit code; include one rejecting case per validator or gate. No proof runs the test suite (the exec gate runs it once): prove specific tests by path (`pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"`), and make the last criterion `pnpm gate --phase static` exits 0 (or an `--only` list without `test`). -->

- [ ] **P1** …

## Scope

<!-- Paths this ticket may change; anything else is a follow-up ticket. One bullet per line: "- `<glob>`", optionally followed by a note ("- `tools/x.mjs` new"); a note starting with "shared:" marks an append-only seam another ticket may also touch ("- `packages/cli/src/program.ts` shared: one registration line"). Globs are repo-relative: `*` and `?` within a segment, `**` as a whole segment; no whitespace, `{`, `}`, `[`, `]`, `!`, leading `/`, empty, `.` or `..` segment. Protected paths may be listed. At least one bullet; `none` is not allowed. -->

## PRD

<!-- Requirement IDs from docs/prd.md (for example V-3), or "process" / "architecture". -->

## Blocked by

<!-- Exactly `none`, or one line of comma-separated issue refs such as `#12, #13`. -->

## Related

<!-- Optional; delete the section if unused (an empty one fails lint). Lines "- #<N> (<kind>): <why>"; kind: pattern (work whose structure to follow), touches (changes the same area; expect to merge main before ship), follow-up-of (the ticket this one was split from). -->

## Playbook

<!-- One of `feature`, `bugfix`, `chore` (see .agents/skills/work-ticket/references/). -->
