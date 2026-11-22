# Fixture: ticket whose only defect is a `## Related` line without a kind

## Goal

Exercise `lintTicketBody`: every section is valid except one `## Related` line.

## Proof criteria

- [ ] **P1** `node tools/ticket.mjs new tools/fixtures/ticket-bad-related.md --status Ready` exits 1.

## Scope

- `tools/fixtures/ticket-bad-related.md`

## PRD

process

## Blocked by

none

## Related

- #2: the walking skeleton is the pattern to follow

## Playbook

chore
