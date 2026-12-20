## Summary

The ticket asked for the read-only step before local-only conversation analysis (L-4): read one
private, already normalized session file only with explicit consent and a trusted local model. The
CLI package now exports `prepareTranscriptInput`. Before any private read, it runs the trusted
opt-in checks of the private review capture and accepts only `decisionModel.provider: "local"`.
Then it reads the standard queue and the named session into a frozen in-memory snapshot. No
command, hook, gate or skill calls it yet. The only visible change is a stricter preflight for
`correct fetch --with-review-context`, listed under Risks and deviations.

## Changes

- Each call needs `consent: true` (exactly `true`) and one session basename ending in `.json` in
  `.aletha/.cache/corrections/`. There is no default or folder listing; paths, URLs, `~`, `-` and
  traversal are refused.
- Trust checks run before the queue or cache is opened: no proof run, gate or CI, and no local task
  mode, not even a local tracker set only in the work tree. The policy on `origin/main` must
  protect itself, `main` and the work tree must have the same `decisionModel`, and `origin` must be
  the policy's repository.
- A missing or hosted provider, including an invalid policy with no provider, gets `L-4 runs
  locally: set decisionModel.provider to "local"`. Nothing looks up a key, sends a probe or
  fetches.
- Loopback follows #228's policy grammar: literal `127.0.0.1`, `localhost` or `[::1]`. Any other
  host, credentials, a path, a query or port 0 makes the policy invalid; nothing is contacted.
- The session must be untracked in every letter case, git-ignored, owned by you with no group or
  other permissions, and a regular file with one name and no link on its path. It is opened once
  without following links and checked again as opened. Reading stops after 1,048,576 bytes,
  requires strict UTF-8 and parses the whole session.
- The standard queue is read with the shared reader, and a missing queue is empty. A linked or
  hard-linked queue, an invalid line, or a bad session refuses the whole run.
- The snapshot is deeply frozen: work tree, checked policy, queue revision (`sha256:`) and entries,
  and candidates. It holds no client or credential. Refusals use fixed texts that never quote
  names, paths, IDs, policy values or errors.
- `screen-access.ts` now shares `trustedRepository`. The capture keeps its refusal order and texts;
  its tests and `correct-fetch` drive pass. The correction-loop doc describes lifecycle, trust and
  operator duties; the four covering maps record unchanged re-drives.

## After merge

none

## Risks and deviations

- The shared checks became stricter for `correct fetch --with-review-context` too. A work-tree policy
  that is a link, has another name or exceeds 1,048,576 bytes is refused as `is not valid`. A git
  `core.fsmonitor` no longer runs. A work-tree path ending in a space is kept, and an unmatchable
  huge protected glob counts as unprotected. A NUL in the folder or in `PATH` is refused as not in
  a git work tree.
- Node has no `openat`. A folder on the path swapped between link checks and open is detected only
  if the opened file's identity changes. The session itself is checked as opened.
- The loopback service is trusted; the local operator runs it. The session file stays until its
  owner removes it, because preparing never deletes it.
- The shared queue reader follows links. Preparation refuses a link or second name with `lstat`
  before reading, then compares identity afterwards, so a swap during the read is refused rather
  than prevented.
- On a case-sensitive file system, a session whose name differs only in case from a tracked file is
  also refused as tracked.

## Untested until merge

none
