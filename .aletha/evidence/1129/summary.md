## Summary

The ticket asked for an opt-in, pure projection of the comment lines a commit adds without a workaround tag, built on the existing `collectCorrections` history walk. Code in `packages/core` can now call `collectCorrectionsWithUntagged` and get, per commit, each such comment's text apart from its identity and the `unclassified` queue row it would become. Nothing calls it yet: `aletha correct collect`, the queue, the policy and every command behave exactly as before, and tagged comments, reverts and review findings are collected as before.

## Changes

- New `collectCorrectionsWithUntagged` in `packages/core`: the same walk, date cut and one diff read per commit as `collectCorrections`, plus the untagged comment candidates by commit; it never adds them to the entries.
- Each candidate holds the comment text only (no marker, delimiter or surrounding code), its identity (commit, committer date, path, new line, and the `source` a tagged line would get: GitHub blob URL or `<sha>:<path>:<line>`) and a queue-valid `unclassified` row noted `workaround comment: comment added in <path>:<line>: <text>`.
- A line with a workaround tag stays one entry and is never a candidate; the default queue path, the selected queue and every evidence root are left out before any text is read.
- The comment reader is lexical and conservative: only file suffixes with a known comment syntax, markers after whitespace and outside quotes, whitespace after a line marker, block lines only below an added opener; anything it cannot bound safely gives nothing.
- The `correct` feature map records the projection; its drive ran again unchanged.

## After merge

none

## Risks and deviations

- The reader leaves out comments it cannot bound from the added lines alone: a line added inside an existing block comment (no added opener directly above), `//note` without a space, comments in files whose suffix it does not know (for example `Dockerfile`, `.txt`, `.php`), and every later line of a run of adjacent added lines below a line that leaves a quote open or opens a heredoc, YAML block scalar or Markdown fence. That includes lines that only look so: a lone apostrophe (`&'static str` in Rust, `Don't` in a plain YAML value) or a `<<` operator (Ruby `class << self`, `arr << x`) blocks the rest of its run.
- What it cannot see from the added lines can still come back as candidate text: a `#`, `//` or HTML comment line inside a string, fence, heredoc or block scalar that was opened on an unchanged line, an indented Markdown code block, a single-quoted HTML attribute, or an embedded language such as a script element in HTML. Nothing queues a candidate; a later screen decides.
- The lines below a tagged block-comment opener (` * more text`) are ordinary comment lines, so they become candidates while the tagged line itself stays its one entry.

## Untested until merge

none
