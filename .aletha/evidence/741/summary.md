## Summary

The ticket asked for a way to show how two texts differ, so `aletha update` (#581) can show a person how a locally changed file differs from the new template instead of overwriting it. `packages/core` now exports `lineDiff(before, after, { from, to })`, which returns the unified diff `diff -u` prints for the same files, or an empty string when the texts are equal. Nothing calls it yet; #581 and #745 will.

## Changes

- `lineDiff` prints `--- <from>`, `+++ <to>` and hunks with up to three lines of context, numbered as `diff -u` numbers them (`@@ -1 +1 @@` for one line, `@@ -0,0 +1,2 @@` for an empty side); changes six unchanged lines apart share a hunk, seven apart get two.
- A text without a final newline gets git's `\ No newline at end of file` after its last line, and its last line differs from the same line with a newline, as in `diff -u`.
- Every printed line, the two names included, goes through `onOneLine`: control characters (an ANSI escape, a tab, every `\r`, CRLF's too), format characters (bidi overrides U+202A–U+202E and U+2066–U+2069, zero-width characters) and U+2028/U+2029 print as `\u{…}`.
- The edits are a shortest edit script (Myers' algorithm, linear-space form): O((N + M) · D) time and O(N + M) space for N and M lines with D lines removed or added. A part of the texts whose shortest script removes and adds more than 2000 lines is shown removed whole and added whole, still a correct diff, so two large unrelated texts stay fast.

## After merge

none

## Risks and deviations

- Where two shortest edit scripts exist, `lineDiff` may pick a different one than `diff -u` or git; both are correct and equally short, so a hunk can show a line as moved differently than git would.
- Past 2000 removed and added lines in one part, the diff is no longer the shortest: that part shows every line removed and added, as the review asked, so time stays bounded.

## Untested until merge

none
