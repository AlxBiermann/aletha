# Review checklist

Compare the diff with the task goal and proof criteria. Do not edit the checkout. Use an isolated
copy for any reproduction that writes files. Cite the file and line and name a concrete fix.

## Trust boundary

- Do decisions about permissions, policy or merging use trusted inputs rather than code or
  configuration from the change being judged? Are credentials limited to the steps needing them?
- Could a new script, dependency, automatically discovered file, instruction, link or path alias
  change what runs or evade protection? Does untrusted text reach a shell or become an option?
- Could a published log, review, artifact or error expose credentials or private data?

## State and idempotence

- On failure, are partial writes, statuses, markers and remote actions safe to retry? Does a retry
  duplicate work or lose someone else's changes? What happens on concurrent runs?
- Can a branch name, environment variable or writable file skip a required check? Do checks use
  current inputs from the right checkout and reject stale results?

## Validators and tests

- Do validators reject unknown and malformed input and report how to correct it? Is there a
  rejecting case for each constraint? Do other readers agree on shared data?
- Do tests exercise the real interface, prove the intended effect and cover failure paths? Could
  a proof pass without the operation ever taking place?

## Process output

- Are exit status, signals, missing output and malformed responses handled? Are machine-readable
  stdout and diagnostic stderr kept separate, with colour and interactive prompts disabled?
- Do the proofs check observable results, run independently and leave the work tree clean?

## Boundaries

- Does policy come from one source? Is decision logic separate from file, network and process IO?
- Do imports respect public interfaces? Is every new export used? Are expensive operations on
  common paths necessary, bounded and free of redundant reads or subprocesses?
