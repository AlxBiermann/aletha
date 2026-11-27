---
name: groom-ticket
description: Slice a requirement ticket labeled needs-grooming into Ready tickets an agent can finish in one PR. Use when the board has nothing Ready, when asked to groom, refine, slice, or plan a ticket, or when ticket.mjs next names a ticket to groom.
---

# Groom a ticket

1. Read the ticket, the rows for its requirement IDs in `docs/prd.md`, the index
   `docs/architecture.md` and the section files it names for the areas the ticket touches.
2. Slice it into tickets that each fit one PR: one behavior, size M at most, ordered by dependency.
   Product logic first, promotion into the gate (`tools/`, human-merged) as its own ticket.
3. Write each ticket as a file following `.github/ISSUE_TEMPLATE/ticket.md`. Proof criteria are
   observable behaviors, each provable by one command, with at least one rejecting case per
   validator or gate. No proof runs the gate's `test` check (the exec gate runs the suite once;
   `evidence.mjs run` refuses it): prove specific tests by path
   (`pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"`, output
   `Tests +[1-9][0-9]* passed`), and make the last criterion `pnpm gate --phase static` exits 0
   (or an `--only` list without `test`); rewrite a `pnpm gate` criterion that way when you tighten
   an existing ticket. Scope lists every path the PR will change, tests, fixtures and feature maps
   included, one bullet per path: `` - `<glob>` `` with an optional note after it
   (``- `tools/x.mjs` new``). Start the note with `shared:` for an append-only seam that other
   tickets touch too (``- `packages/cli/src/program.ts` shared: one registration line``). A ticket
   that changes the architecture text lists the section file `docs/architecture/<area>.md`, not the
   index. Globs are repo-relative with `*`, `?` and `**` only; prose belongs in `## Goal`;
   `new --status Ready` refuses anything else. List blockers by number. Under `## Related`, add a
   `pattern` line for merged or open work whose structure the ticket should copy, and a `touches`
   line for every open ticket that changes the same files or config, so the agent expects to merge
   `main`. Delete the section when neither applies.
4. Create them: `node tools/ticket.mjs new <file> --status Ready --priority <parent> --size <XS-M>
--milestone "<parent>" --label <module>`.
5. On the parent: add a task list of the new tickets, replace label `needs-grooming` with `tracker`,
   leave it in Backlog.
6. Close every `tracker` ticket whose listed tickets are all closed.

A decision only the owner can make (pricing, naming, scope cuts): `node tools/ticket.mjs block`
on the parent instead of guessing.
