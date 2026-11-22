# Fixture: ticket whose only defect is a prose `## Scope` line

## Goal

Exercise `lintTicketBody`: every section is valid except the `## Scope` line, which is prose
instead of a bullet with a backticked glob.

## Proof criteria

- [ ] **P1** `node tools/ticket.mjs new tools/fixtures/ticket-bad-scope.md --status Ready` exits 1.

## Scope

Whatever the change needs.

## PRD

process

## Blocked by

none

## Related

- #158 (pattern): the Scope grammar this fixture violates

## Playbook

chore
