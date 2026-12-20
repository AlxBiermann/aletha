## Summary

The ticket asked for the read-only step that comes before local-only conversation analysis (L-4):
read one private, already normalized session file only with explicit consent and a trusted local
model. The CLI package now exports `prepareTranscriptInput`. Before it reads anything private, it
checks the same trusted opt-in on `origin/main` as the private review capture and accepts only
`decisionModel.provider: "local"`. Then it reads the standard queue and the one named session into
a frozen in-memory snapshot. No command, hook, gate or skill calls it yet, so nothing changes
for a user of the repo today.

## Changes

- Each call needs `consent: true` and one session basename ending in `.json` in
  `.aletha/.cache/corrections/`. There is no default or folder listing, and paths, URLs, `~`, `-`
  and traversal are refused.
- Trust checks run before the queue or cache is opened: no proof run, gate or CI, and no local
  task mode. The policy on `origin/main` must protect itself, the same `decisionModel` must be on
  `main` and in the work tree, and `origin` must be the policy's repository. A missing or hosted
  provider gets `L-4 runs locally: set decisionModel.provider to "local"`, with no key lookup,
  probe or fetch.
- The loopback rule is the policy grammar of #228: literal `127.0.0.1`, `localhost` or `[::1]`.
  Any other host, credentials, a path, a query or port 0 makes the policy invalid, and nothing is
  contacted.
- The session file must be untracked, git-ignored, owned by you with mode 600, a regular file
  with one name and no link on its path. It is opened once without following links and checked
  again as opened. Reading stops after 1,048,576 bytes, decodes strict UTF-8 and parses the whole
  session.
- The standard queue is read with the shared reader; a missing queue counts as empty. A linked or
  hard-linked queue, an invalid line, or a bad session refuses the whole run.
- The snapshot is deeply frozen: work tree, checked policy, queue revision (`sha256:`) and entries,
  and the candidates. It holds no client or credential, and refusals use fixed texts that never
  quote names, paths, IDs, policy values or errors.
- `screen-access.ts` now has the shared `trustedRepository`. The capture's refusal order and texts
  are unchanged, and its tests and drive still pass.
- `docs/architecture/correction-loop.md` documents the lifecycle, trust assumptions and the
  operator's job: trust the loopback service and remove the file. The four covering feature maps
  record their unchanged re-drives.

## After merge

none

## Risks and deviations

- Node has no `openat`. A folder on the path that is swapped between the link checks and the open
  is not detected unless the opened file also changes identity. The file itself is checked as the
  opened object.
- Whatever listens on the loopback port is trusted: the operator runs that service. The session
  file stays until its owner removes it; preparing never deletes it.
- The queue is read with the shared reader, which follows a link. The preparation refuses a link
  or second name with `lstat` before reading and compares identity afterwards, so a swap during
  the read is refused rather than prevented.

## Untested until merge

none
